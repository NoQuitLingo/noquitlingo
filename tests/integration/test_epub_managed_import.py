# ruff: noqa: F811 -- pytest imports shared parameterized fixtures by name.
"""Real targeted EPUB candidate -> byte lifecycle -> index/publication transactions.

Not the upload HTTP/job cutover: this qualifies the import owners with real parser
output, SQLite/PostgreSQL, and local/deterministic S3. No live provider secrets.
"""

import asyncio
from datetime import timedelta
import gzip
import json
import shutil
import threading

import pytest
from sqlalchemy import func, select, text

from app.core.datetime_utils import utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject, ManagedObjectPublication
from app.services.content.core.content_publications import (
    ContentPublicationError,
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.zip_members import iter_zip_member_bytes
from app.services.content.index.managed_build_policy import current_managed_build_policy
from app.services.content.reading.epub_import_builder import (
    build_epub_import_candidate,
    PACK_NAME,
)
from app.services.content.reading.epub_import_publication import publish_epub_candidate
from app.services.content.reading.reading_content_indexer import (
    activate_managed_epub_index,
)
from app.services.core.managed_storage import StorageError, fingerprint
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.test_epub_import_builder import image_book

pytestmark = pytest.mark.integration


async def prepare_input(publications, tmp_path, *, alternate_codec=False):
    files, sessions, ids, _ = publications
    source, image = image_book(
        tmp_path / "source.epub", alternate_codec=alternate_codec
    )
    identity = fingerprint(source)
    output = tmp_path / "candidate"
    await files.work.run(
        build_epub_import_candidate, source, output, filename="stable-alias.epub"
    )
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        item.checksum = "sha256:" + identity.sha256
        item.status = "processing"
        await db.commit()
    return source, image, identity, output


def publication_scope(
    publications, source, identity, output, *, operation="accepted-intake"
):
    files, sessions, _, _ = publications
    return publish_epub_candidate(
        files,
        sessions,
        operation_key=operation,
        original_path=source,
        original_identity=identity,
        original_media_type="application/epub+zip",
        render_path=source,
        output_dir=output,
    )


async def activate(
    sessions,
    item_id,
    candidate,
    *,
    previous=None,
    operation="accepted-intake",
    user="alice",
    fail=False,
):
    async with sessions() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        await activate_managed_epub_index(
            db,
            item_id=item_id,
            candidate=candidate.index,
            expected_artifact_key=previous,
            expected_source_checksum="sha256:" + candidate.index.render_sha256,
            build_fingerprint=candidate.spec.build_fingerprint,
            cover_variants=candidate.cover_variants,
            has_cover=candidate.has_cover,
        )
        publication_id = await prepare_content_publication(
            db,
            item_id=item_id,
            operation_key=operation,
            spec=candidate.spec,
        )
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id=user
        )
        item = await get_source_item_content(db, item_id)
        assert (
            item.detail_json["managed_build_policy"]
            == current_managed_build_policy(
                "epub", source_format=item.detail_json["source_format"]
            ).fingerprint
        )
        if fail:
            raise RuntimeError("injected transaction failure")
        await db.commit()
        return publication_id


@pytest.mark.asyncio
@pytest.mark.parametrize("alternate_codec", [False, True])
async def test_targeted_import_has_private_exact_reads_after_all_preparation_is_gone(
    publications, tmp_path, monkeypatch, alternate_codec
):
    files, sessions, ids, provider = publications
    source, image, identity, output = await prepare_input(
        publications, tmp_path, alternate_codec=alternate_codec
    )
    expected_articles = json.loads(gzip.decompress((output / PACK_NAME).read_bytes()))[
        "payload"
    ]["articles"]
    engine = sessions.kw["bind"]
    original_publish = files.storage.publish
    original_read = files.storage.read_range

    def checked_publish(*args, **kwargs):
        assert engine.pool.checkedout() == 0
        return original_publish(*args, **kwargs)

    def checked_read(*args, **kwargs):
        assert engine.pool.checkedout() == 0
        return original_read(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", checked_publish)
    monkeypatch.setattr(files.storage, "read_range", checked_read)
    async with publication_scope(publications, source, identity, output) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
        spec = candidate.spec
    calls = len([call for call in provider.calls if call[0] == "put"])
    # Completed-component replay reuses byte receipts, including a prepared image.
    async with publication_scope(publications, source, identity, output) as repeated:
        assert repeated.spec == spec
        assert (
            await activate(sessions, ids[1], repeated, previous=spec.revision)
            == publication_id
        )
    assert len([call for call in provider.calls if call[0] == "put"]) == calls
    async with sessions() as db:
        assert await db.scalar(
            select(func.count()).select_from(ManagedObject)
        ) == 5 + int(alternate_codec)  # Equal tiny cover variants share one object.
        assert set(await db.scalars(select(ManagedObjectPublication.state))) == {
            "released"
        }
        assert set(await db.scalars(select(ManagedObject.state))) == {"ready"}
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 1
        )
        assert (await db.get(SourceItem, ids[0])).active_epub_artifact_key is None
        assert (
            await db.scalar(
                select(SourceItemUnit.source_id).where(
                    SourceItemUnit.source_item_id == ids[0]
                )
            )
            == "epub:stable@u8:0"
        )
    source.unlink()
    shutil.rmtree(output)
    # Exact chapter reads depend on neither original nor full-canonical local cache.
    for unit in spec.units:
        async with sessions() as db:
            snapshot = await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], source_id=unit.source_id
            )
        member = snapshot.resource.delivery
        payload = await files.read_range(
            snapshot.resource.object_id,
            start=member.offset,
            end=member.offset + member.length - 1,
        )
        assert (
            json.loads(gzip.decompress(payload)) == expected_articles[unit.unit_index]
        )
    async with sessions() as db:
        cover = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], resource_key="cover"
        )
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="bob", item_id=ids[1], resource_key="cover"
            )
        await activate_content_publication(
            db, item_id=ids[1], publication_id=publication_id, user_id="bob"
        )
        await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
        await db.commit()
    if cover.resource.delivery.kind == "zip_member":
        member = cover.resource.delivery
        encoded = await files.read_range(
            cover.resource.object_id,
            start=member.offset,
            end=member.offset + member.length - 1,
        )
        assert b"".join(iter_zip_member_bytes([encoded], member)) == image
    else:
        assert (
            await files.read_range(
                cover.resource.object_id, start=0, end=cover.object_size - 1
            )
            == image
        )
    async with sessions() as db:
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="cover"
            )
        assert (
            await resolve_content_resource(
                db, user_id="bob", item_id=ids[1], resource_key="cover"
            )
        ).publication_id == publication_id
        await withdraw_content_entry(db, item_id=ids[1], user_id="bob")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=29)) == 0
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 5 + int(
        alternate_codec
    )
    async with sessions() as db:
        assert await db.scalar(
            select(func.count())
            .select_from(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == ids[1])
        ) == len(spec.units)
        assert list(
            (
                await db.execute(
                    text(
                        "SELECT user_id, position FROM retained_learning ORDER BY user_id"
                    )
                )
            ).all()
        ) == [("alice", 12), ("bob", 45)]


@pytest.mark.asyncio
async def test_index_publication_and_membership_roll_back_together(
    publications, tmp_path
):
    files, sessions, ids, _ = publications
    source, _, identity, output = await prepare_input(publications, tmp_path)
    with pytest.raises(RuntimeError, match="injected"):
        async with publication_scope(
            publications, source, identity, output
        ) as candidate:
            await activate(sessions, ids[1], candidate, fail=True)
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        assert item.active_epub_artifact_key is None and item.status == "processing"
        assert "managed_build_policy" not in item.detail_json
        assert (
            await db.scalar(
                select(func.count())
                .select_from(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == ids[1])
            )
            == 0
        )
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}
    assert (
        source.exists() and output.exists()
    )  # caller still owns acquisition/workspace


@pytest.mark.asyncio
async def test_stale_candidate_does_not_replace_an_active_index(publications, tmp_path):
    files, sessions, ids, _ = publications
    source, _, identity, output = await prepare_input(publications, tmp_path)
    async with publication_scope(publications, source, identity, output) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
    async with publication_scope(
        publications, source, identity, output, operation="stale"
    ) as candidate:
        with pytest.raises(ContentPublicationError, match="content.revision_changed"):
            await activate(
                sessions, ids[1], candidate, previous=None, operation="stale"
            )
    async with sessions() as db:
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="canonical"
            )
        ).publication_id == publication_id
        assert set(await db.scalars(select(ManagedObject.state))) == {"ready"}


@pytest.mark.asyncio
async def test_original_and_exact_converted_input_are_distinct_recoverable_resources(
    publications, tmp_path
):
    files, sessions, _, _ = publications
    render, _, _, output = await prepare_input(publications, tmp_path)
    original = tmp_path / "source-original"
    # This service receives already validated/converter-owned inputs. Converter
    # qualification remains at that owner; do not claim these bytes are a MOBI.
    original.write_bytes(b"synthetic prevalidated original representation")
    async with publish_epub_candidate(
        files,
        sessions,
        operation_key="conversion",
        original_path=original,
        original_identity=fingerprint(original),
        original_media_type="application/x-mobipocket-ebook",
        render_path=render,
        output_dir=output,
    ) as candidate:
        resources = {resource.key: resource for resource in candidate.spec.resources}
        assert resources["source"].object_id != resources["render"].object_id
        assert resources["source"].role == "source"
        assert resources["render"].role == "render_input"
        assert all(
            resource.object_id == resources["render"].object_id
            for resource in candidate.spec.resources
            if resource.role == "image" or resource.key == "cover"
        )
        assert resources["cover-thumb"].object_id == resources["cover-large"].object_id
        assert resources["cover-thumb"].object_id != resources["render"].object_id
        assert (
            await files.read_range(
                resources["source"].object_id, start=0, end=original.stat().st_size - 1
            )
            == original.read_bytes()
        )
        assert (
            await files.read_range(
                resources["render"].object_id, start=0, end=render.stat().st_size - 1
            )
            == render.read_bytes()
        )
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 6
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}


@pytest.mark.asyncio
async def test_same_model_identity_drift_is_rejected_without_losing_active_units(
    publications, tmp_path
):
    from dataclasses import replace

    _, sessions, ids, _ = publications
    source, _, identity, output = await prepare_input(publications, tmp_path)
    async with publication_scope(publications, source, identity, output) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
        changed = [dict(entry) for entry in candidate.index.entries]
        changed[0]["progress_total"] += 1
        altered = replace(
            candidate,
            index=candidate.index.model_copy(update={"entries": tuple(changed)}),
        )
        with pytest.raises(ContentPublicationError, match="content.unit_map_changed"):
            await activate(
                sessions,
                ids[1],
                altered,
                previous=candidate.spec.revision,
                operation="bad-replacement",
            )
    async with sessions() as db:
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="canonical"
            )
        ).publication_id == publication_id
        assert (
            await db.scalar(
                select(SourceItemUnit.progress_total).where(
                    SourceItemUnit.source_item_id == ids[1],
                    SourceItemUnit.unit_index == changed[0]["unit_index"],
                )
            )
            == changed[0]["progress_total"] - 1
        )


@pytest.mark.asyncio
async def test_activation_rechecks_source_identity_after_postgres_item_lock_wait(
    publications, tmp_path
):
    from app.services.content.core.library_entries import lock_imported_item

    _, sessions, ids, _ = publications
    if sessions.kw["bind"].dialect.name != "postgresql":
        pytest.skip("PostgreSQL row-lock interleaving")
    source, _, identity, output = await prepare_input(publications, tmp_path)
    async with publication_scope(publications, source, identity, output) as candidate:
        async with sessions() as holder:
            item = await lock_imported_item(holder, ids[1])
            item.checksum = "sha256:" + "f" * 64
            await holder.flush()
            waiter = asyncio.create_task(activate(sessions, ids[1], candidate))
            try:
                await asyncio.sleep(0.1)
                assert not waiter.done()
                await holder.commit()
                with pytest.raises(
                    ContentPublicationError, match="content.revision_changed"
                ):
                    await asyncio.wait_for(waiter, 5)
            finally:
                if not waiter.done():
                    waiter.cancel()
                    await asyncio.gather(waiter, return_exceptions=True)
    async with sessions() as db:
        assert (await db.get(SourceItem, ids[1])).active_epub_artifact_key is None
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["mutated_pack", "storage_failure", "cancel"])
async def test_partial_publication_or_cancellation_never_grants_entry_and_releases_preparations(
    publications, tmp_path, monkeypatch, failure
):
    files, sessions, _, provider = publications
    source, _, identity, output = await prepare_input(publications, tmp_path)
    original = files.storage.publish
    count = 0
    entered, release = threading.Event(), threading.Event()

    def publish(*args, **kwargs):
        nonlocal count
        count += 1
        if count == 2 and failure in {"storage_failure", "cancel"}:
            if failure == "storage_failure":
                raise StorageError("storage.publication_failed")
            entered.set()
            assert release.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", publish)
    if failure == "mutated_pack":
        with (output / PACK_NAME).open("ab") as output_file:
            output_file.write(b"mutated after build")

    async def run():
        async with publication_scope(publications, source, identity, output):
            pytest.fail("incomplete candidate yielded for activation")

    if failure == "cancel":
        task = asyncio.create_task(run())
        assert await asyncio.to_thread(entered.wait, 10)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        with pytest.raises(StorageError):
            await run()
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert set(await db.scalars(select(ManagedObjectPublication.state))) <= {
            "released",
            "failed",
        }
        assert set(await db.scalars(select(ManagedObject.state))) <= {
            "retired",
            "failed",
        }
    assert count == 2  # no automatic retry after partial provider failure
