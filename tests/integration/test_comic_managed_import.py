# ruff: noqa: F811 -- pytest imports shared parameterized fixtures by name.
"""Complete Comic candidates over SQLite/PostgreSQL and local/deterministic S3."""

import asyncio
from datetime import timedelta
import shutil
import threading
from zipfile import ZIP_BZIP2, ZIP_DEFLATED

import pytest
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.comic import comic_import as importer
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    ContentPublicationError,
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.core.zip_members import iter_zip_member_bytes
from app.services.content.index.managed_build_policy import current_managed_build_policy
from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    resolve_archive_tool,
)
from app.services.content_providers.comic.delivery_manifest import ComicDeliveryManifest
from app.services.core.managed_storage import StorageError
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.test_comic_import import comic_input

pytestmark = pytest.mark.integration


async def candidate_input(publications, tmp_path, kind="zip"):
    if kind == "rar" and resolve_archive_tool(ArchiveToolConfig()) is None:
        pytest.skip("Real RAR qualification needs 7-Zip")
    files, sessions, ids, _ = publications
    source, images = comic_input(
        tmp_path / "input.upload",
        "zip" if kind == "prepared" else kind,
        ZIP_BZIP2 if kind == "prepared" else ZIP_DEFLATED,
    )
    output = tmp_path / "candidate"
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        item_id = item.item_id
    summary = await files.work.run(
        importer.build_comic_import_candidate,
        source,
        output,
        item_id=item_id,
        filename={"rar": "stable.cbr", "epub": "stable.epub"}.get(kind, "stable.cbz"),
    )
    async with sessions() as db:
        comic_source = ContentSource(
            source_id="builtin:visual-reading:local",
            source_type="visual-reading",
            title="Comics",
            status="active",
        )
        db.add(comic_source)
        await db.flush()
        item = await db.get(SourceItem, ids[1])
        item.source_db_id = comic_source.id
        item.item_type = "comic_book"
        item.status = "processing"
        item.checksum = summary.revision
        item.detail_json = {"source_mtime_ns": 123, "cover": {"stale": True}}
        await db.commit()
    return source, output, summary, images


def publish_scope(publications, source, output, summary, operation="comic-intake"):
    files, sessions, _, _ = publications
    return importer.publish_comic_candidate(
        files,
        sessions,
        operation_key=operation,
        source=source,
        output_dir=output,
        summary=summary,
    )


async def activate(
    sessions,
    item_id,
    candidate,
    *,
    previous=None,
    operation="comic-intake",
    user="alice",
    fail=False,
):
    async with sessions() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        await importer.activate_managed_comic_index(
            db,
            item_id=item_id,
            candidate=candidate,
            expected_index_fingerprint=previous,
        )
        publication_id = await prepare_content_publication(
            db, item_id=item_id, operation_key=operation, spec=candidate.spec
        )
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id=user
        )
        item = await get_source_item_content(db, item_id)
        assert (
            item.detail_json["managed_build_policy"]
            == current_managed_build_policy("comic").fingerprint
        )
        if fail:
            raise RuntimeError("injected activation failure")
        await db.commit()
    return publication_id


async def read_resource(files, snapshot):
    resource = snapshot.resource
    if resource.delivery.kind == "zip_member":
        delivery = resource.delivery
        data = await files.read_range(
            resource.object_id,
            start=delivery.offset,
            end=delivery.offset + delivery.length - 1,
        )
        return b"".join(iter_zip_member_bytes([data], delivery))
    async with files.stream(resource.object_id) as stream:
        output = bytearray()
        while chunk := await stream.read():
            output.extend(chunk)
        return bytes(output)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["zip", "epub", "prepared", "rar"])
async def test_complete_private_publication_survives_removal_of_all_preparation_inputs(
    publications, tmp_path, monkeypatch, kind
):
    files, sessions, ids, provider = publications
    source, output, summary, images = await candidate_input(
        publications, tmp_path, kind
    )
    candidate_input_map = importer.load_comic_import_candidate(output, summary)
    expected_pages = [images[p.entry_name] for p in candidate_input_map.pages]
    # Tiny cover variants are byte-identical and share one additional object.
    expected_count = 6 if kind in {"prepared", "rar"} else 3
    publish = files.storage.publish
    seen_page_files = []

    def check(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        active = list(output.glob("page-*/original"))
        seen_page_files.append(len(active))
        assert len(active) <= 1  # Never an expanded comic beside the original.
        return publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", check)
    async with publish_scope(publications, source, output, summary) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
        manifest, spec = candidate.manifest, candidate.spec
    assert max(seen_page_files) == (1 if kind in {"prepared", "rar"} else 0)
    puts = len([call for call in provider.calls if call[0] == "put"])
    async with publish_scope(publications, source, output, summary) as repeated:
        assert (
            await activate(
                sessions, ids[1], repeated, previous=spec.build_fingerprint, user="bob"
            )
            == publication_id
        )
    assert len([call for call in provider.calls if call[0] == "put"]) == puts
    assert not list(output.glob("page-*"))
    source.unlink()
    shutil.rmtree(output)
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObject))
            == expected_count
        )
        item = await get_source_item_content(db, ids[1])
        assert "source_mtime_ns" not in item.detail_json
        assert (
            item.detail_json["cover"]
            == manifest.metadata.cover_variants.shelf_metadata()
        )
        assert "path=cover-large" in item.cover_url
        unit = await db.scalar(
            select(SourceItemUnit).where(SourceItemUnit.source_item_id == ids[1])
        )
        assert (
            unit.source_id == manifest.metadata.source_id and unit.progress_total == 3
        )
        directory = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], source_id=unit.source_id
        )
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="mallory", item_id=ids[1], resource_key="pages/0"
            )
    encoded = await read_resource(files, directory)
    assert ComicDeliveryManifest.model_validate_json(encoded) == manifest
    assert b"entry_name" not in encoded and str(tmp_path).encode() not in encoded
    for index, expected in enumerate(expected_pages):
        async with sessions() as db:
            snapshot = await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key=f"pages/{index}"
            )
        assert await read_resource(files, snapshot) == expected
        assert snapshot.revision == summary.revision
        assert manifest.pages[index].byte_size == len(expected)
    async with sessions() as db:
        cover = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], resource_key="cover"
        )
        page = await resolve_content_resource(
            db,
            user_id="alice",
            item_id=ids[1],
            resource_key=manifest.metadata.cover_asset_path,
        )
        assert cover.resource.object_id == page.resource.object_id
        assert cover.resource.delivery == page.resource.delivery
        thumb = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], resource_key="cover-thumb"
        )
        large = await resolve_content_resource(
            db, user_id="alice", item_id=ids[1], resource_key="cover-large"
        )
        assert thumb.resource.object_id == large.resource.object_id
        assert thumb.resource.object_id != cover.resource.object_id
        await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 0
    async with sessions() as db:
        with pytest.raises(ContentPublicationError):
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="pages/0"
            )
        await resolve_content_resource(
            db, user_id="bob", item_id=ids[1], resource_key="pages/0"
        )
        await withdraw_content_entry(db, item_id=ids[1], user_id="bob")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=29)) == 0
    assert await files.collect(now=utc_now() + timedelta(days=31)) == expected_count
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
async def test_failed_activation_keeps_previous_state_and_releases_all_preparation(
    publications, tmp_path
):
    files, sessions, ids, _ = publications
    source, output, summary, _ = await candidate_input(
        publications, tmp_path, "prepared"
    )
    with pytest.raises(RuntimeError, match="injected"):
        async with publish_scope(publications, source, output, summary) as candidate:
            await activate(sessions, ids[1], candidate, fail=True)
    assert not list(output.glob("page-*"))
    async with sessions() as db:
        assert (await db.get(SourceItem, ids[1])).status == "processing"
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}


@pytest.mark.asyncio
async def test_stale_index_and_changed_source_cannot_replace_current_publication(
    publications, tmp_path
):
    _, sessions, ids, _ = publications
    source, output, summary, _ = await candidate_input(publications, tmp_path)
    async with publish_scope(publications, source, output, summary) as candidate:
        await activate(sessions, ids[1], candidate)
        with pytest.raises(ContentPublicationError, match="content.revision_changed"):
            await activate(sessions, ids[1], candidate, operation="stale")
    with source.open("ab") as stream:
        stream.write(b"changed")
    with pytest.raises(StorageError, match="storage.source_changed"):
        async with publish_scope(
            publications, source, output, summary, operation="changed"
        ):
            pytest.fail("changed source was accepted")
    async with sessions() as db:
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="pages/0"
            )
        ).revision == summary.revision


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["provider", "corrupt_page"])
async def test_partial_prepared_page_failure_never_yields_an_activatable_directory(
    publications, tmp_path, monkeypatch, failure
):
    files, sessions, _, _ = publications
    source, output, summary, _ = await candidate_input(
        publications, tmp_path, "prepared"
    )
    if failure == "provider":
        publish, calls = files.storage.publish, 0

        def fail(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 3:
                raise StorageError("storage.provider_unavailable")
            return publish(*args, **kwargs)

        monkeypatch.setattr(files.storage, "publish", fail)
    else:
        prepare = importer._prepare_page

        def fail(source, output, candidate, page):
            if page.index == 1:
                raise importer.ComicImportError("content.invalid_member")
            return prepare(source, output, candidate, page)

        monkeypatch.setattr(importer, "_prepare_page", fail)
    with pytest.raises((StorageError, importer.ComicImportError)):
        async with publish_scope(publications, source, output, summary):
            pytest.fail("incomplete comic was yielded")
    assert not list(output.glob("page-*"))
    assert not (output / importer.COMIC_MANIFEST_NAME).exists()
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert "ready" not in set(await db.scalars(select(ManagedObject.state)))


@pytest.mark.asyncio
async def test_canceled_native_preparation_drains_and_discards_unclaimed_page(
    publications, tmp_path, monkeypatch
):
    _, sessions, _, _ = publications
    source, output, summary, _ = await candidate_input(
        publications, tmp_path, "prepared"
    )
    entered, finish = threading.Event(), threading.Event()
    prepare = importer._prepare_page

    def pause(*args):
        result = prepare(*args)
        entered.set()
        assert finish.wait(10)
        return result

    monkeypatch.setattr(importer, "_prepare_page", pause)

    async def run():
        async with publish_scope(publications, source, output, summary):
            pytest.fail("canceled candidate was yielded")

    task = asyncio.create_task(run())
    try:
        assert await asyncio.to_thread(entered.wait, 10)
        task.cancel()
        await asyncio.sleep(0.02)
        task.cancel()
        assert not task.done() and list(output.glob("page-*/original"))
    finally:
        finish.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not list(output.glob("page-*"))
    async with sessions() as db:
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}
