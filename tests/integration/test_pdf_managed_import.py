# ruff: noqa: F811 -- pytest imports shared parameterized fixtures by name.
"""PDF import owners against actual SQL and local/deterministic-S3 byte receipts."""

from datetime import timedelta
import shutil

import pytest
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.reading.pdf_import import (
    build_pdf_import_candidate,
    publish_pdf_candidate,
    activate_managed_pdf_index,
)
from app.services.content.index.managed_build_policy import current_managed_build_policy
from app.services.core.managed_storage import StorageError
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.test_pdf_import import pdf_input

pytestmark = pytest.mark.integration


async def candidate_input(publications, tmp_path, shape="flat"):
    files, sessions, ids, _ = publications
    source = pdf_input(tmp_path / "input.upload", shape)
    output = tmp_path / "candidate"
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        item_id = item.item_id
    summary = await files.work.run(
        build_pdf_import_candidate,
        source,
        output,
        item_id=item_id,
        filename="stable.pdf",
        title="Validated title",
    )
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        item.status = "processing"
        item.checksum = summary.revision
        item.detail_json = {"source_format": "pdf", "source_mtime_ns": 123}
        await db.commit()
    return source, output, summary


def publish_scope(publications, source, output, summary, operation="pdf-intake"):
    files, sessions, _, _ = publications
    return publish_pdf_candidate(
        files,
        sessions,
        operation_key=operation,
        source=source,
        output_dir=output,
        summary=summary,
    )


async def activate(
    sessions, item_id, candidate, *, previous=None, operation="pdf-intake", fail=False
):
    async with sessions() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        await activate_managed_pdf_index(
            db,
            item_id=item_id,
            candidate=candidate,
            expected_index_fingerprint=previous,
        )
        publication_id = await prepare_content_publication(
            db, item_id=item_id, operation_key=operation, spec=candidate.spec
        )
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id="alice"
        )
        item = await get_source_item_content(db, item_id)
        assert (
            item.detail_json["managed_build_policy"]
            == current_managed_build_policy("pdf").fingerprint
        )
        if fail:
            raise RuntimeError("injected commit failure")
        await db.commit()
    return publication_id


@pytest.mark.asyncio
@pytest.mark.parametrize("shape", ["flat", "nested", "unqualified"])
async def test_retained_original_and_attested_directory_survive_preparation_removal(
    publications, tmp_path, monkeypatch, shape
):
    files, sessions, ids, provider = publications
    source, output, summary = await candidate_input(publications, tmp_path, shape)
    original = source.read_bytes()
    engine = sessions.kw["bind"]
    publish = files.storage.publish

    def check(*args, **kwargs):
        assert engine.pool.checkedout() == 0
        return publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", check)
    async with publish_scope(publications, source, output, summary) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
        spec = candidate.spec
        expected_policy = candidate.manifest.pdf_load_policy
    count = len([call for call in provider.calls if call[0] == "put"])
    async with publish_scope(publications, source, output, summary) as repeated:
        assert (
            await activate(sessions, ids[1], repeated, previous=spec.build_fingerprint)
            == publication_id
        )
    assert len([call for call in provider.calls if call[0] == "put"]) == count
    source.unlink()
    shutil.rmtree(output)
    async with sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == ids[1])
            .options(source_unit_content_options())
        )
        assert unit.source_id == spec.units[0].source_id
        assert unit.progress_total == summary.page_count
        assert unit.detail_json.get("pdf_load_policy") == (
            expected_policy.as_dict() if expected_policy else None
        )
        item = await get_source_item_content(db, ids[1])
        assert "source_mtime_ns" not in item.detail_json
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 4
        snapshot = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], source_id=unit.source_id
        )
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="bob", item_id=ids[1], resource_key="document"
            )
    assert snapshot.revision == summary.revision
    assert snapshot.object_size == len(original)
    assert (
        await files.read_range(snapshot.resource.object_id, start=7, end=60)
        == original[7:61]
    )
    async with files.stream(snapshot.resource.object_id) as stream:
        body = bytearray()
        while chunk := await stream.read():
            body.extend(chunk)
    assert bytes(body) == original
    async with sessions() as db:
        await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=29)) == 0
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 4
    async with sessions() as db:
        assert (
            await db.scalar(
                select(func.count())
                .select_from(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == ids[1])
            )
            == 1
        )


@pytest.mark.asyncio
async def test_failed_activation_rolls_back_index_entry_and_byte_references(
    publications, tmp_path
):
    files, sessions, ids, _ = publications
    source, output, summary = await candidate_input(publications, tmp_path)
    with pytest.raises(RuntimeError, match="injected"):
        async with publish_scope(publications, source, output, summary) as candidate:
            await activate(sessions, ids[1], candidate, fail=True)
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        assert item.status == "processing"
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


@pytest.mark.asyncio
async def test_changed_source_and_stale_build_cannot_activate(publications, tmp_path):
    _, sessions, ids, _ = publications
    source, output, summary = await candidate_input(publications, tmp_path)
    async with publish_scope(publications, source, output, summary) as candidate:
        await activate(sessions, ids[1], candidate)
        with pytest.raises(ContentPublicationError, match="content.revision_changed"):
            await activate(
                sessions, ids[1], candidate, previous=None, operation="stale"
            )
    with source.open("ab") as output_file:
        output_file.write(b"changed after verification")
    with pytest.raises(StorageError, match="storage.source_changed"):
        async with publish_scope(
            publications, source, output, summary, operation="changed"
        ):
            pytest.fail("changed source was accepted")
    async with sessions() as db:
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="document"
            )
        ).revision == summary.revision
