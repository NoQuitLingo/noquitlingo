# ruff: noqa: F811 -- shared parameterized pytest fixtures are imported by name.
"""Managed Comic reads: real SQL admission, local/fake S3, no remaining inputs."""

import asyncio
from contextlib import AsyncExitStack
from dataclasses import replace
import random
import shutil
import threading
from zipfile import ZIP_BZIP2, ZIP_DEFLATED, ZIP_STORED, ZipFile

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.comic import comic_import as importer
from app.services.content.comic import managed_comic_read as reader
from app.services.content.comic.comic_cover_service import _build_thumbnail_bytes
from app.services.content.comic.comic_page_variant_service import (
    _build_optimized_page_bytes,
    _current_config,
)
from app.services.content.core.content_payloads import source_unit_content_options
from app.services.content.core.content_publications import (
    activate_content_publication,
    withdraw_content_entry,
)
from app.services.content_providers.comic.epub_comic_adapter import (
    build_epub_comic_manifest,
)
from app.services.content_providers.comic.library_repository import (
    ComicLibraryRepository,
)
from app.services.content_providers.comic.manifest import build_comic_manifest
from app.services.content_providers.comic.manifest_builder import (
    build_comic_bundle_from_manifest,
)
from app.services.core import managed_storage
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_comic_managed_import import activate, publish_scope
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database as shared_database  # noqa: F401
from tests.test_comic_import import comic_input, image_bytes

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def library_database(shared_database):
    """Use the shared owned-schema safety checks, but enforce a single connection."""
    parent, _ = shared_database
    connect_args = {}
    if parent.dialect.name == "postgresql":
        async with parent.connect() as conn:
            schema = await conn.scalar(text("SELECT current_schema()"))
        connect_args = {
            "server_settings": {"search_path": schema, "statement_timeout": "10000"}
        }
    engine = create_async_engine(
        parent.url,
        pool_size=1,
        max_overflow=0,
        pool_timeout=2,
        connect_args=connect_args,
    )
    if engine.dialect.name == "sqlite":
        install_sqlite_pragmas(engine, database_url=str(parent.url))
    try:
        yield (
            engine,
            async_sessionmaker(engine, expire_on_commit=False, autoflush=False),
        )
    finally:
        await engine.dispose()


async def _publish(
    publications, tmp_path, kind="zip", *, large=False, large_bytes=8 * 1024**2 + 1
):
    files, sessions, ids, _ = publications
    source, images = comic_input(
        tmp_path / "input.upload",
        "epub" if kind == "epub" else "zip",
        {"stored": ZIP_STORED, "prepared": ZIP_BZIP2}.get(kind, ZIP_DEFLATED),
    )
    if large:
        # A valid small PNG with incompressible trailing bytes gives an exact ZIP
        # span >8 MiB, without a huge native pixel allocation in this lean gate.
        images["2.png"] = image_bytes() + random.Random(17).randbytes(large_bytes)
        with ZipFile(
            source,
            "w",
            compression={"stored": ZIP_STORED, "prepared": ZIP_BZIP2}.get(
                kind, ZIP_DEFLATED
            ),
        ) as archive:
            for name, value in images.items():
                archive.writestr(name, value)
    async with sessions() as db:
        item_id = (await db.get(SourceItem, ids[1])).item_id
    filename = "stable.epub" if kind == "epub" else "stable.cbz"
    output = tmp_path / "candidate"
    summary = await files.work.run(
        importer.build_comic_import_candidate,
        source,
        output,
        item_id=item_id,
        filename=filename,
    )
    candidate = importer.load_comic_import_candidate(output, summary)
    expected = tuple(images[page.entry_name] for page in candidate.pages)
    legacy_manifest = (
        build_epub_comic_manifest if kind == "epub" else build_comic_manifest
    )(archive_path=source, filename=filename, item_id=item_id)
    legacy = build_comic_bundle_from_manifest(legacy_manifest).model_dump(mode="json")
    for page in legacy["metadata"]["page_refs"]:
        page.pop("locator")  # Optional backend debug locator is deliberately gone.
        if page["byte_size"] is None:
            # The old image-page EPUB adapter omitted size; the import-qualified
            # directory adds the exact original size without changing page identity.
            page["byte_size"] = len(expected[page["index"]])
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
        item.detail_json = {}
        await db.commit()
    async with publish_scope(publications, source, output, summary) as published:
        await activate(sessions, ids[1], published)
    source.unlink()
    shutil.rmtree(output)
    return published.manifest, expected, legacy


async def _resolve(
    publications, *, path=None, user="alice", revision=None, source_id=None
):
    _, sessions, ids, _ = publications
    async with sessions() as db:
        if source_id is None:
            source_id = await db.scalar(
                select(SourceItemUnit.source_id).where(
                    SourceItemUnit.source_item_id == ids[1]
                )
            )
        return await reader.resolve_comic_read(
            db,
            user_id=user,
            item_id=ids[1],
            source_id=source_id,
            revision=revision,
            path=path,
        )


def _guard_io(publications, monkeypatch):
    files, sessions, _, provider = publications
    calls = []
    original_range, original_open = files.storage.read_range, files.storage.open_read

    def check(operation, receipt, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        calls.append((operation, receipt.sha256, kwargs))

    def read_range(receipt, **kwargs):
        check("range", receipt, **kwargs)
        return original_range(receipt, **kwargs)

    def open_read(receipt, **kwargs):
        check("stream", receipt, **kwargs)
        return original_open(receipt, **kwargs)

    def forbidden(*args, **kwargs):
        raise AssertionError("Ordinary Comic read reopened or materialized an archive")

    monkeypatch.setattr(files.storage, "read_range", read_range)
    monkeypatch.setattr(files.storage, "open_read", open_read)
    monkeypatch.setattr(files, "materialize", forbidden)
    monkeypatch.setattr(managed_storage, "fingerprint", forbidden)
    monkeypatch.setattr(ZipFile, "__init__", forbidden)
    monkeypatch.setattr(ComicLibraryRepository, "get_manifest_for_item", forbidden)
    monkeypatch.setattr(ComicLibraryRepository, "list_books", forbidden)

    def check_provider():
        assert sessions.kw["bind"].pool.checkedout() == 0

    provider.before_get = check_provider
    return calls


def _safe_error(exc, code, status, *, retryable=False):
    assert exc.value.code == code.replace("_", ".")
    assert exc.value.status_code == status
    assert exc.value.retryable is retryable
    assert exc.value.detail == "This comic is unavailable. Reopen it and try again."
    assert exc.value.headers["Cache-Control"] == "private, no-store"
    if retryable:
        assert exc.value.headers["Retry-After"] == "1"


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["stored", "zip", "prepared", "epub"])
async def test_manifest_bundle_parity_and_exact_images_without_inputs(
    publications, tmp_path, monkeypatch, kind
):
    files, _, _, _ = publications
    manifest, expected, legacy = await _publish(publications, tmp_path, kind)
    calls = _guard_io(publications, monkeypatch)
    read = await _resolve(publications, revision=manifest.metadata.revision)
    async with AsyncExitStack() as stack:
        actual = await reader.comic_manifest(files, read, stack)
        assert actual == manifest
        bundle = await reader.comic_bundle(files, read, stack)
        projected = bundle.model_dump(mode="json")
        assert projected["metadata"].pop("image_delivery_urls") == {
            f"pages/{index}": (
                f"/api/content/delivery/image/{read.directory.item_id}/pages/{index}"
                f"?revision=sha256%3A{manifest.metadata.source_sha256}"
            )
            for index in range(len(expected))
        }
        assert projected == legacy
        assert files.read_cache.used_bytes >= 12 * read.directory.object_size
        assert "entry_name" not in bundle.model_dump_json()
        assert "object_id" not in bundle.model_dump_json()
        assert str(tmp_path) not in bundle.model_dump_json()
    expected_ranges = {
        (read.directory.object_sha256, 0, read.directory.object_size - 1)
    }
    for index, payload in enumerate(expected):
        read = await _resolve(publications, path=f"pages/{index}")
        async with AsyncExitStack() as stack:
            assert await reader.comic_image(files, read, stack, original=True) == (
                payload,
                "image/png",
            )
            assert files.read_cache.used_bytes >= len(payload)
        resource = read.image
        delivery = resource.resource.delivery
        start, end = (
            (delivery.offset, delivery.offset + delivery.length - 1)
            if delivery.kind == "zip_member"
            else (0, resource.object_size - 1)
        )
        expected_ranges.add((resource.object_sha256, start, end))
        assert not files._readers
    cover_index = int(manifest.metadata.cover_asset_path.removeprefix("pages/"))
    cover = await _resolve(publications, path="cover")
    async with AsyncExitStack() as stack:
        assert await reader.comic_image(files, cover, stack, original=True) == (
            expected[cover_index],
            "image/png",
        )
    assert {
        (digest, args["start"], args["end"])
        for operation, digest, args in calls
        if operation != "provider"
    } == expected_ranges
    assert not files._readers and files.read_cache._users == 0


@pytest.mark.asyncio
async def test_display_and_cover_transforms_keep_original_ocr_fidelity(
    publications, tmp_path, monkeypatch
):
    files, _, _, _ = publications
    manifest, expected, _ = await _publish(publications, tmp_path)
    _guard_io(publications, monkeypatch)
    monkeypatch.setattr(reader.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True)
    monkeypatch.setattr(reader.settings, "COMIC_PAGE_OPTIMIZATION_FORMAT", "webp")
    config = _current_config()
    optimized = _build_optimized_page_bytes(expected[0], config)
    display = (
        (optimized, config.media_type)
        if len(optimized) < len(expected[0])
        else (expected[0], "image/png")
    )
    page = await _resolve(publications, path="pages/0")
    async with AsyncExitStack() as stack:
        assert await reader.comic_image(files, page, stack) == display
        assert await reader.comic_image(files, page, stack, original=True) == (
            expected[0],
            "image/png",
        )
    monkeypatch.setattr(reader.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", False)
    async with AsyncExitStack() as stack:
        assert await reader.comic_image(files, page, stack) == (
            expected[0],
            "image/png",
        )
    cover = await _resolve(publications, path="cover-thumb")
    index = int(manifest.metadata.cover_asset_path.removeprefix("pages/"))
    async with AsyncExitStack() as stack:
        assert await reader.comic_image(files, cover, stack) == (
            _build_thumbnail_bytes(expected[index])[0],
            "image/webp",
        )

    def fail(*args, **kwargs):
        pytest.fail("prepared covers must not enter native pixel work")

    monkeypatch.setattr(reader, "_image_working_bytes", fail)
    monkeypatch.setattr(reader, "_display_image", fail)
    monkeypatch.setattr(reader.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True)
    for key in ("cover-thumb", "cover-large"):
        cover = await _resolve(publications, path=key)
        async with AsyncExitStack() as stack:
            payload, media_type = await reader.comic_image(files, cover, stack)
            assert media_type == "image/webp" and payload.startswith(b"RIFF")
    assert not files._readers and files.read_cache._users == 0


@pytest.mark.asyncio
async def test_invalid_selectors_bounds_and_stale_index_fail_before_io(
    publications, tmp_path, monkeypatch
):
    _, sessions, ids, _ = publications
    await _publish(publications, tmp_path)
    calls = _guard_io(publications, monkeypatch)
    for path, status in [
        ("pages/-1", 400),
        ("pages/01", 400),
        ("pages/10000", 400),
        ("pages/3", 404),
        ("../pages/0", 400),
        ("pages/0/extra", 400),
        ("source", 400),
        ("resources", 400),
    ]:
        with pytest.raises(ApplicationError) as exc:
            await _resolve(publications, path=path)
        _safe_error(
            exc,
            "comic.invalid.request" if status == 400 else "content.not_found",
            status,
        )
    for source_id in [
        "comic:stable-1:1",
        "comic:stable-1:00",
        "comic:stable-1:0:extra",
        "pdf:stable-1:0",
    ]:
        with pytest.raises(ApplicationError) as exc:
            await _resolve(publications, source_id=source_id)
        _safe_error(exc, "comic.invalid.request", 400)
    with pytest.raises(ApplicationError) as exc:
        await _resolve(publications, path="pages/0", revision="sha256:" + "0" * 64)
    _safe_error(exc, "content.revision_changed", 409)
    with pytest.raises(ApplicationError) as exc:
        await _resolve(publications, path="cover", user="mallory")
    _safe_error(exc, "content.not_found", 404)
    async with sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == ids[1])
            .options(source_unit_content_options())
        )
        unit.detail_json = {
            **unit.detail_json,
            "document_revision": "sha256:" + "0" * 64,
        }
        await db.commit()
    for path in (None, "pages/0", "cover"):
        with pytest.raises(ApplicationError) as exc:
            await _resolve(publications, path=path)
        _safe_error(exc, "content.not_found", 404)
    assert calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["zip", "prepared"])
async def test_cross_publication_and_inconsistent_image_bindings_fail_closed(
    publications, tmp_path, monkeypatch, kind
):
    files, _, _, _ = publications
    await _publish(publications, tmp_path, kind)
    calls = _guard_io(publications, monkeypatch)
    read = await _resolve(publications, path="pages/0")
    image = read.image
    cases = [
        (replace(read, source_id="comic:another:0"), 502),
        (
            replace(
                read,
                source=replace(read.source, object_size=read.source.object_size + 1),
            ),
            502,
        ),
        (replace(read, image=replace(image, publication_id="different")), 409),
        (replace(read, image=replace(image, item_id=image.item_id + 1)), 409),
        (replace(read, image=replace(image, revision="sha256:" + "0" * 64)), 409),
        (replace(read, image=replace(image, kind="pdf")), 502),
        (replace(read, image=replace(image, object_sha256="0" * 64)), 502),
        (
            replace(
                read,
                image=replace(
                    image,
                    resource=image.resource.model_copy(
                        update={"media_type": "image/jpeg"}
                    ),
                ),
            ),
            502,
        ),
    ]
    if kind == "zip":
        cases.append(
            (
                replace(
                    read,
                    image=replace(
                        image,
                        resource=image.resource.model_copy(
                            update={
                                "delivery": image.resource.delivery.model_copy(
                                    update={"crc32": 0}
                                )
                            }
                        ),
                    ),
                ),
                502,
            )
        )
    else:
        cases.append(
            (
                replace(read, image=replace(image, object_size=image.object_size + 1)),
                502,
            )
        )
    for invalid, status in cases:
        async with AsyncExitStack() as stack:
            with pytest.raises(ApplicationError) as exc:
                await reader.comic_image(files, invalid, stack, original=True)
            _safe_error(
                exc,
                "content.revision_changed"
                if status == 409
                else "content.resource.integrity.failed",
                status,
            )
            assert (
                files.read_cache._users == 0
            )  # failure releases before caller teardown
            assert not files._readers
    # Even when the directory cache is warm, no mismatched page is fetched.
    assert all(
        digest == read.directory.object_sha256
        for operation, digest, _ in calls
        if operation != "provider"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("corruption", ["json", "identity", "page"])
async def test_invalid_directory_is_safe_and_does_not_read_any_image(
    publications, tmp_path, monkeypatch, corruption
):
    files, _, _, _ = publications
    await _publish(publications, tmp_path)
    calls = _guard_io(publications, monkeypatch)
    read = await _resolve(publications, path="pages/0")
    original_range = files.storage.read_range

    def corrupt(receipt, **kwargs):
        data = original_range(receipt, **kwargs)
        assert receipt.sha256 == read.directory.object_sha256
        if corruption == "json":
            return b"!" + data[1:]
        if corruption == "identity":
            return data.replace(b"stable-1", b"changed1")
        return data.replace(b'"index":0', b'"index":9')

    monkeypatch.setattr(files.storage, "read_range", corrupt)
    async with AsyncExitStack() as stack:
        with pytest.raises(ApplicationError) as exc:
            await reader.comic_image(files, read, stack, original=True)
        _safe_error(exc, "content.resource.integrity.failed", 502)
    assert all(
        digest == read.directory.object_sha256
        for operation, digest, _ in calls
        if operation != "provider"
    )
    assert not files._readers and files.read_cache._users == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["stored", "zip", "prepared"])
async def test_corrupt_selected_page_fails_integrity_and_releases_leases(
    publications, tmp_path, monkeypatch, kind
):
    files, _, _, _ = publications
    await _publish(publications, tmp_path, kind)
    _guard_io(publications, monkeypatch)
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(retained_bytes=0)
    read = await _resolve(publications, path="pages/0")
    original_range = files.storage.read_range

    def corrupt(receipt, **kwargs):
        data = original_range(receipt, **kwargs)
        if receipt.sha256 == read.directory.object_sha256:
            return data
        if kind == "prepared":
            return data[:-1]  # Whole immutable objects retain length/receipt checks.
        changed = bytearray(data)
        changed[len(changed) // 2] ^= 1  # Existing ZIP CRC/deflate checks must fail.
        return bytes(changed)

    monkeypatch.setattr(files.storage, "read_range", corrupt)
    async with AsyncExitStack() as stack:
        with pytest.raises(ApplicationError) as exc:
            await reader.comic_image(files, read, stack, original=True)
        _safe_error(exc, "content.resource.integrity.failed", 502)
        assert files.read_cache.used_bytes == 0 and not files._readers


@pytest.mark.asyncio
async def test_withdrawal_denies_fresh_reads_despite_warm_shared_bytes(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    await _publish(publications, tmp_path)
    calls = _guard_io(publications, monkeypatch)
    for path in (None, "pages/0", "cover"):
        read = await _resolve(publications, path=path)
        async with AsyncExitStack() as stack:
            if path is None:
                await reader.comic_bundle(files, read, stack)
            else:
                await reader.comic_image(files, read, stack, original=True)
    async with sessions() as db:
        await activate_content_publication(
            db, item_id=ids[1], publication_id=read.source.publication_id, user_id="bob"
        )
        await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
        await db.commit()
    previous = list(calls)
    for path in (None, "pages/0", "cover", "cover-thumb"):
        with pytest.raises(ApplicationError) as exc:
            await _resolve(publications, path=path)
        _safe_error(exc, "content.not_found", 404)
    bob = await _resolve(publications, path="pages/0", user="bob")
    async with AsyncExitStack() as stack:
        assert await reader.comic_image(files, bob, stack, original=True)
    assert calls == previous
    async with sessions() as db:
        await withdraw_content_entry(db, item_id=ids[1], user_id="bob")
        await db.commit()
    with pytest.raises(ApplicationError) as exc:
        await _resolve(publications, path="pages/0", user="bob")
    _safe_error(exc, "content.not_found", 404)
    assert calls == previous


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_single_connection_is_free_while_io_waits_and_cancellation_drains(
    publications, tmp_path, monkeypatch, cancel
):
    files, sessions, _, _ = publications
    await _publish(publications, tmp_path)
    _guard_io(publications, monkeypatch)
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(retained_bytes=0)
    entered, finish = threading.Event(), threading.Event()
    original_range = files.storage.read_range

    def pause(*args, **kwargs):
        entered.set()
        assert finish.wait(10)
        return original_range(*args, **kwargs)

    monkeypatch.setattr(files.storage, "read_range", pause)

    async def consume():
        read = await _resolve(publications, path="pages/0")
        async with AsyncExitStack() as stack:
            return await reader.comic_image(files, read, stack, original=True)

    task = asyncio.create_task(consume())
    try:
        assert await asyncio.to_thread(entered.wait, 10)
        engine = sessions.kw["bind"]
        assert engine.pool.size() == 1 and engine.pool.checkedout() == 0
        async with asyncio.timeout(2):
            async with sessions() as db:
                assert await db.scalar(select(SourceItem.id).limit(1))
        if cancel:
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done() and files._readers
    finally:
        finish.set()
    if cancel:
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        assert await task
    assert not files._readers and files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("pressure", ["model", "pixels", "worker", "memory"])
async def test_capacity_errors_and_prepared_covers_release_owned_memory(
    publications, tmp_path, monkeypatch, pressure
):
    files, _, _, _ = publications
    await _publish(publications, tmp_path)
    calls = _guard_io(publications, monkeypatch)
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(retained_bytes=0)
    read = await _resolve(
        publications, path="cover-thumb" if pressure == "pixels" else "pages/0"
    )
    if pressure == "pixels":
        monkeypatch.setattr(reader.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True)
        monkeypatch.setattr(reader, "_image_working_bytes", lambda _: 64 * 1024**2 + 1)
    elif pressure in {"worker", "memory"}:

        async def busy(*args, **kwargs):
            if pressure == "memory":
                raise MemoryError("private allocator details")
            raise StorageError("storage.busy", retryable=True)

        monkeypatch.setattr(files.work, "run", busy)
    async with AsyncExitStack() as stack:
        if pressure == "model":
            stack.enter_context(files.read_cache.reserve(64 * 1024**2))
        if pressure == "pixels":
            payload, media_type = await reader.comic_image(files, read, stack)
            assert media_type == "image/webp" and payload.startswith(b"RIFF")
        else:
            with pytest.raises(ApplicationError) as exc:
                await reader.comic_image(files, read, stack)
            _safe_error(exc, "content.resource.busy", 503, retryable=True)
    assert not files._readers and files.read_cache.used_bytes == 0
    if pressure in {"model", "worker", "memory"}:
        assert calls == []


@pytest.mark.asyncio
async def test_optional_display_pixel_capacity_keeps_admitted_original_available(
    publications, tmp_path, monkeypatch
):
    files, _, _, _ = publications
    _, expected, _ = await _publish(publications, tmp_path)
    _guard_io(publications, monkeypatch)
    monkeypatch.setattr(reader.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True)
    monkeypatch.setattr(reader, "_image_working_bytes", lambda _: 192 * 1024**2)

    def forbidden(*args, **kwargs):
        pytest.fail("unadmitted native pixel work must not run")

    monkeypatch.setattr(reader, "_display_image", forbidden)
    read = await _resolve(publications, path="pages/0")
    async with AsyncExitStack() as stack:
        assert await reader.comic_image(files, read, stack) == (
            expected[0],
            "image/png",
        )
    assert not files._readers and files.read_cache._users == 0


@pytest.mark.asyncio
async def test_large_compressed_page_uses_one_contiguous_stream_or_retryable_admission(
    publications, tmp_path, monkeypatch
):
    files, _, _, provider = publications
    _, expected, _ = await _publish(publications, tmp_path, large=True)
    calls = _guard_io(publications, monkeypatch)
    read = await _resolve(publications, path="pages/0")
    assert read.image.resource.delivery.length > 8 * 1024**2
    before_gets = sum(call[0] == "get" for call in provider.calls)
    async with AsyncExitStack() as stack:
        assert await reader.comic_image(files, read, stack, original=True) == (
            expected[0],
            "image/png",
        )
        assert files.read_cache.used_bytes >= 3 * len(expected[0])
    streams = [
        (digest, kwargs)
        for op, digest, kwargs in calls
        if op == "stream" and digest == read.image.object_sha256
    ]
    member = read.image.resource.delivery
    assert streams == [
        (
            read.image.object_sha256,
            {"start": member.offset, "end": member.offset + member.length - 1},
        )
    ]
    if files.storage.default == "s3":
        assert (
            sum(call[0] == "get" for call in provider.calls) - before_gets == 2
        )  # directory + exact page
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)
    calls.clear()
    async with AsyncExitStack() as stack:
        with pytest.raises(ApplicationError) as exc:
            await reader.comic_image(files, read, stack, original=True)
        _safe_error(exc, "content.resource.busy", 503, retryable=True)
    assert all(digest == read.directory.object_sha256 for _, digest, _ in calls)
    assert files.read_cache.used_bytes == 0 and not files._readers
