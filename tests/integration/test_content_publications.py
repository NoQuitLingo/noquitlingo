"""Typed publications over real SQL and both managed byte adapters."""

import asyncio
from datetime import timedelta

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import pytest_asyncio
from sqlalchemy import event, func, select, text, update
from sqlalchemy.exc import IntegrityError

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
    retire_prepared_publication,
    withdraw_content_entry,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage
from tests.helpers.managed_storage import fake_s3
from tests.integration.test_library_entries import library_database, seed_runtime  # noqa: F401
from tests.test_content_publication_migration import load_publication_migration

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def publications(library_database, request, tmp_path):  # noqa: F811 - shared SQL fixture
    engine, sessions = library_database
    ids = await seed_runtime(engine, sessions)
    async with engine.begin() as conn:
        for table in (
            ManagedObject.__table__,
            ManagedObjectPublication.__table__,
            ManagedObjectReference.__table__,
        ):
            await conn.run_sync(table.create)

        def upgrade(c):
            with Operations.context(MigrationContext.configure(c)):
                load_publication_migration().upgrade()

        await conn.run_sync(upgrade)
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    try:
        yield files, sessions, ids, provider
    finally:
        await files.aclose()


def pdf_spec(item_id, published, *, build="a"):
    return ContentPublicationSpec(
        kind="pdf",
        revision="sha256:" + published.receipt.sha256,
        build_fingerprint=build * 64,
        resources=(
            ContentResourceSpec(
                key="document",
                role="source",
                object_id=published.object_id,
                media_type="application/pdf",
                delivery=WholeObjectDelivery(),
            ),
        ),
        units=(
            ContentUnitSpec(
                source_id=f"pdf:stable-{item_id}:0",
                unit_index=0,
                resource_key="document",
            ),
        ),
    )


async def index_pdf(db, item_id, revision):
    item = await db.get(SourceItem, item_id)
    item.checksum = revision
    item.detail_json = {"source_format": "pdf", "indexed_pdf_revision": revision}
    unit = await db.scalar(
        select(SourceItemUnit).where(SourceItemUnit.source_item_id == item_id)
    )
    if unit is None:
        unit = SourceItemUnit(
            source_item_id=item_id, title="Pages", progress_unit="page", unit_index=0
        )
        db.add(unit)
    unit.source_id = f"pdf:stable-{item_id}:0"
    unit.source_type = "pdf"
    unit.status = "active"
    unit.detail_json = {"document_revision": revision}
    await db.flush()


async def publish_pdf(
    publications,
    tmp_path,
    *,
    item_id=None,
    operation="first",
    user="alice",
    payload=b"synthetic verified document bytes",
    build="a",
):
    files, sessions, ids, _ = publications
    item_id = item_id or ids[0]
    path = tmp_path / operation
    path.write_bytes(payload)
    published = await files.publish(
        path, operation_key=operation, content_type="application/pdf"
    )
    spec = pdf_spec(item_id, published, build=build)
    async with sessions() as db:
        await index_pdf(db, item_id, spec.revision)
        publication_id = await prepare_content_publication(
            db, item_id=item_id, operation_key=operation, spec=spec
        )
        await files.release_publication(db, operation)
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id=user
        )
        await db.commit()
    return publication_id, published, spec


@pytest.mark.asyncio
async def test_private_entries_share_bytes_without_merging_items_or_histories(
    publications, tmp_path
):
    files, sessions, (a, b, _), provider = publications
    pub_a, published, spec = await publish_pdf(publications, tmp_path, item_id=a)
    pub_b, reused, _ = await publish_pdf(
        publications, tmp_path, item_id=b, operation="other-package", user="bob"
    )
    assert reused.object_id == published.object_id
    assert pub_a != pub_b
    async with sessions() as db:
        for user, item, accepted in [
            ("alice", a, True),
            ("bob", a, False),
            ("bob", b, True),
            ("alice", b, False),
            (None, a, False),
        ]:
            if accepted:
                snapshot = await resolve_content_resource(
                    db, user_id=user, item_id=item, resource_key="document"
                )
                assert snapshot.resource.object_id == published.object_id
            else:
                with pytest.raises(ContentPublicationError, match="content.not_found"):
                    await resolve_content_resource(
                        db, user_id=user, item_id=item, resource_key="document"
                    )
        # A second verified intake can independently include the same domain item.
        await activate_content_publication(
            db, item_id=a, publication_id=pub_a, user_id="bob"
        )
        await withdraw_content_entry(db, item_id=a, user_id="alice")
        await db.commit()
    async with sessions() as db:
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="alice", item_id=a, resource_key="document"
            )
        assert (
            await resolve_content_resource(
                db, user_id="bob", item_id=a, source_id=spec.units[0].source_id
            )
        ).publication_id == pub_a
        await withdraw_content_entry(db, item_id=a, user_id="bob")
        await db.commit()
    assert (
        await files.collect(now=utc_now() + timedelta(days=31)) == 0
    )  # distinct package B still live
    async with sessions() as db:
        await withdraw_content_entry(db, item_id=b, user_id="bob")
        await db.commit()
    async with sessions() as db:
        assert (await db.get(ManagedObject, published.object_id)).state == "retired"
        # Recovery-period reimport reuses bytes and the same private history link.
        await activate_content_publication(
            db, item_id=a, publication_id=pub_a, user_id="alice"
        )
        await db.commit()
    assert await files.read_range(published.object_id, start=0, end=8) == b"synthetic"
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 2
        )
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 1
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 3
        assert list(
            (
                await db.execute(
                    text("SELECT * FROM retained_learning ORDER BY user_id")
                )
            ).all()
        ) == [
            ("alice", "epub:stable@u8:0", 12),
            ("bob", "epub:stable@u8:0", 45),
        ]


@pytest.mark.asyncio
async def test_account_command_preserves_other_entries_and_retires_only_last_reference(
    publications,
    tmp_path,
    monkeypatch,
):
    from app.models.content.content_upload_orm import (
        ContentUploadAsset,
        ContentUploadClaim,
    )
    from app.services.content.core import library_commands

    files, sessions, (item_id, *_), provider = publications
    publication, published, spec = await publish_pdf(publications, tmp_path)
    async with sessions.kw["bind"].begin() as conn:
        for model in (ContentUploadAsset, ContentUploadClaim):
            await conn.run_sync(model.__table__.create)
    async with sessions() as db:
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication, user_id="bob"
        )
        item = await db.get(SourceItem, item_id)
        opaque_id = item.item_id
        db.add(
            ContentUploadAsset(
                id="upload",
                sha256="c" * 64,
                format="pdf",
                content_kind="reading",
                media_type="application/pdf",
                size_bytes=10,
                source_item_id=item_id,
                status="ready",
            )
        )
        await db.flush()
        for user in ("alice", "bob"):
            db.add(
                ContentUploadClaim(
                    asset_id="upload",
                    user_id=user,
                    original_filename="private.pdf",
                    inclusion_pending=True,
                )
            )
        await db.commit()
    calls = list(provider.calls)

    async def fail_cache(_user):
        raise RuntimeError("optional cache bump failed")

    monkeypatch.setattr(library_commands, "invalidate_content", fail_cache)
    removed = await library_commands.remove_imported_library_entry(
        sessions, user_id="alice", kind="reading", item_id=opaque_id
    )
    assert removed.learning_data_retained
    assert (
        await library_commands.remove_imported_library_entry(
            sessions, user_id="alice", kind="reading", item_id=opaque_id
        )
        == removed
    )
    async with sessions() as db:
        assert dict(
            (
                await db.execute(
                    select(
                        ContentUploadClaim.user_id, ContentUploadClaim.inclusion_pending
                    )
                )
            ).all()
        ) == {"alice": False, "bob": True}
        assert (await db.get(ManagedObject, published.object_id)).state == "ready"
        assert (
            await resolve_content_resource(
                db, user_id="bob", item_id=item_id, resource_key="document"
            )
        ).publication_id == publication
    await library_commands.remove_imported_library_entry(
        sessions, user_id="bob", kind="reading", item_id=opaque_id
    )
    async with sessions() as db:
        obj = await db.get(ManagedObject, published.object_id)
        assert obj.state == "retired"
        assert obj.retire_after > utc_now() + timedelta(days=29)
        assert (await db.get(SourceItem, item_id)).status == "active"
        assert await db.scalar(select(func.count()).select_from(SourceItemUnit)) == 1
        assert await db.scalar(text("SELECT count(*) FROM retained_learning")) == 2
    assert provider.calls == calls  # No synchronous provider deletion or file scan.


@pytest.mark.asyncio
async def test_candidate_failure_and_revision_change_preserve_old_active_publication(
    publications, tmp_path
):
    files, sessions, (item, *_), _ = publications
    old, published, spec = await publish_pdf(publications, tmp_path)
    replacement = spec.model_copy(update={"build_fingerprint": "b" * 64})
    async with sessions() as db:
        candidate = await prepare_content_publication(
            db, item_id=item, operation_key="replacement", spec=replacement
        )
        await db.commit()
    async with sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit).where(SourceItemUnit.source_item_id == item)
        )
        unit.source_id = "pdf:wrong:0"
        await db.flush()
        with pytest.raises(ContentPublicationError, match="content.unit_map_changed"):
            await activate_content_publication(
                db, item_id=item, publication_id=candidate, user_id="alice"
            )
        await db.rollback()
    async with sessions() as db:
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=item, resource_key="document"
            )
        ).publication_id == old
        await activate_content_publication(
            db, item_id=item, publication_id=candidate, user_id="alice"
        )
        await db.commit()
    async with sessions() as db:
        assert (await db.get(ContentPublication, old)).state == "retired"
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=item, resource_key="document"
            )
        ).publication_id == candidate
        with pytest.raises(
            ContentPublicationError, match="content.publication_unavailable"
        ):
            await activate_content_publication(
                db, item_id=item, publication_id=old, user_id="alice"
            )
        with pytest.raises(ContentPublicationError, match="content.revision_changed"):
            await resolve_content_resource(
                db,
                user_id="alice",
                item_id=item,
                resource_key="document",
                expected_revision="sha256:" + "f" * 64,
            )
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 0


@pytest.mark.asyncio
async def test_prepare_replay_concurrency_and_different_map_conflict(
    publications, tmp_path
):
    _, sessions, (item, *_), _ = publications
    old, _, spec = await publish_pdf(publications, tmp_path)

    async def prepare():
        async with sessions() as db:
            result = await prepare_content_publication(
                db, item_id=item, operation_key="candidate", spec=spec
            )
            await db.commit()
            return result

    left, right = await asyncio.gather(prepare(), prepare())
    assert left == right
    async with sessions() as db:
        assert (
            await db.scalar(
                select(func.count()).select_from(ContentPublicationResource)
            )
            == 2
        )
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 2
        )
        with pytest.raises(ContentPublicationError, match="content.operation_conflict"):
            await prepare_content_publication(
                db,
                item_id=item,
                operation_key="candidate",
                spec=spec.model_copy(update={"build_fingerprint": "c" * 64}),
            )
        await retire_prepared_publication(db, item_id=item, publication_id=left)
        await retire_prepared_publication(db, item_id=item, publication_id=left)
        await db.commit()
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObjectReference))
            == 1
        )
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=item, resource_key="document"
            )
        ).publication_id == old


@pytest.mark.asyncio
async def test_exact_read_is_one_admitted_query_with_no_provider_work(
    publications, tmp_path
):
    _, sessions, (item, *_), provider = publications
    publication, _, spec = await publish_pdf(publications, tmp_path)
    calls = list(provider.calls)
    async with sessions() as db:
        await db.connection()
        engine = db.get_bind()
        statements = []

        def capture(_conn, _cursor, statement, _params, _context, _many):
            statements.append(statement)

        event.listen(engine, "before_cursor_execute", capture)
        try:
            snapshot = await resolve_content_resource(
                db, user_id="alice", item_id=item, source_id=spec.units[0].source_id
            )
        finally:
            event.remove(engine, "before_cursor_execute", capture)
    assert snapshot.publication_id == publication
    assert len(statements) == 1
    assert "library_entries" in statements[0] and "EXISTS" in statements[0]
    assert provider.calls == calls


@pytest.mark.asyncio
async def test_missing_objects_and_out_of_bounds_maps_cannot_publish(
    publications, tmp_path
):
    _, sessions, (item, *_), _ = publications
    old, published, spec = await publish_pdf(publications, tmp_path)
    image = ContentResourceSpec(
        key="pages/0",
        role="image",
        object_id=published.object_id,
        media_type="image/jpeg",
        delivery=ZipMemberDelivery(
            method="stored",
            offset=published.receipt.size_bytes,
            length=10,
            decoded_length=10,
            crc32=0,
        ),
    )
    invalid = ContentPublicationSpec(
        **{**spec.model_dump(mode="python"), "resources": (*spec.resources, image)}
    )
    async with sessions() as db:
        with pytest.raises(
            ContentPublicationError, match="content.invalid_publication"
        ):
            await prepare_content_publication(
                db, item_id=item, operation_key="bad-map", spec=invalid
            )
        missing = spec.resources[0].model_copy(update={"object_id": "f" * 32})
        with pytest.raises(
            ContentPublicationError, match="content.incomplete_publication"
        ):
            await prepare_content_publication(
                db,
                item_id=item,
                operation_key="missing-object",
                spec=spec.model_copy(update={"resources": (missing,)}),
            )
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 1
        )
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=item, resource_key="document"
            )
        ).publication_id == old


@pytest.mark.asyncio
async def test_expired_bytes_cannot_be_revived_by_entry_or_old_publication(
    publications, tmp_path
):
    files, sessions, (item, *_), _ = publications
    publication, published, _ = await publish_pdf(publications, tmp_path)
    async with sessions() as db:
        await withdraw_content_entry(db, item_id=item, user_id="alice")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 1
    async with sessions() as db:
        from app.services.core.managed_storage import StorageError

        with pytest.raises(StorageError, match="storage.not_ready"):
            await activate_content_publication(
                db, item_id=item, publication_id=publication, user_id="alice"
            )
        await db.rollback()
    async with sessions() as db:
        assert not await db.scalar(
            select(LibraryEntry.user_id).where(LibraryEntry.status == "active")
        )
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="alice", item_id=item, resource_key="document"
            )
        assert (await db.get(ManagedObject, published.object_id)).state == "deleted"


@pytest.mark.asyncio
async def test_schema_constraints_and_read_corruption_fail_closed(
    publications, tmp_path
):
    _, sessions, (item, other, *_), _ = publications
    publication, _, spec = await publish_pdf(publications, tmp_path)
    async with sessions() as db:
        candidate = await prepare_content_publication(
            db, item_id=item, operation_key="candidate", spec=spec
        )
        await db.commit()
    async with sessions() as db:
        with pytest.raises(IntegrityError):
            async with db.begin_nested():
                await db.execute(
                    update(ContentPublication)
                    .where(ContentPublication.id == candidate)
                    .values(state="active")
                )
        with pytest.raises(IntegrityError):
            async with db.begin_nested():
                db.add(
                    ContentPublicationUnit(
                        publication_id=candidate,
                        source_id="pdf:other:99",
                        unit_index=99,
                        resource_key="missing",
                    )
                )
                await db.flush()
        resource = await db.get(ContentPublicationResource, (publication, "document"))
        resource.delivery_json = {
            "kind": "object",
            "provider_url": "https://forbidden.invalid",
        }
        await db.flush()
        with pytest.raises(
            ContentPublicationError, match="content.invalid_publication"
        ):
            await resolve_content_resource(
                db, user_id="alice", item_id=item, resource_key="document"
            )
        await db.rollback()
    async with sessions() as db:
        source = await db.get(SourceItem, item)
        source.checksum = "sha256:" + "f" * 64
        await db.flush()
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="alice", item_id=item, resource_key="document"
            )
        with pytest.raises(ContentPublicationError, match="content.revision_changed"):
            await activate_content_publication(
                db, item_id=item, publication_id=candidate, user_id="alice"
            )
        await db.rollback()
