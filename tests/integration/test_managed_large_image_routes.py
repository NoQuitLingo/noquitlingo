# ruff: noqa: F811 -- shared parameterized database/intake fixtures
"""Valid imported images larger than server RAM admission still stream exactly."""

from io import BytesIO
from random import Random
from zipfile import ZIP_DEFLATED, ZIP_LZMA, ZipFile

from httpx import ASGITransport, AsyncClient
from PIL import Image
import pytest
from sqlalchemy import select

from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.comic import managed_comic_read
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_workspace import StorageWorkspaces
from app.services.core.source_id import build_epub_source_id
from tests.integration import test_comic_managed_read as comic_fixture
from tests.integration.test_comic_managed_read import library_database  # noqa: F401
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database as shared_database  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.integration.test_managed_reading_upload import reading_upload, uploaded  # noqa: F401
from tests.test_epub_import_builder import image_book
from tests.helpers.local_retention import assert_ephemeral, assert_retained

pytestmark = pytest.mark.integration
RAM_BYTES = 384 * 1024


def forbid_file_fallback(monkeypatch, files, sessions):
    def forbidden(*args, **kwargs):
        raise AssertionError("image delivery cannot hydrate/hash/reparse its archive")

    monkeypatch.setattr(files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    for name in ("resolve_filename", "_load_epub", "_load_access_epub"):
        monkeypatch.setattr(EpubProvider, name, forbidden)
    opened = []
    original = files.storage.open_read

    def checked(receipt, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        assert files.read_cache.used_bytes <= RAM_BYTES
        opened.append((receipt.sha256, kwargs))
        return original(receipt, **kwargs)

    monkeypatch.setattr(files.storage, "open_read", checked)
    return opened


def assert_released(files):
    assert not files._readers and files.read_cache._users == 0
    assert files.read_cache.used_bytes == files.read_cache._retained
    assert files.workspaces.budget.used_bytes == 0
    assert not list(files.workspaces.root.iterdir())


@pytest.mark.asyncio
@pytest.mark.parametrize("prepared", [False, True])
async def test_epub_image_and_original_cover_stream_with_small_ram_and_no_source(
    reading_upload, tmp_path, monkeypatch, prepared
):
    module, files, sessions, store, _ = reading_upload
    source, _ = image_book(tmp_path / "source.epub")
    with ZipFile(source) as archive:
        entries = [(info, archive.read(info)) for info in archive.infolist()]
    output = BytesIO()
    Image.frombytes("RGB", (600, 500), Random(7).randbytes(600 * 500 * 3)).save(
        output, format="PNG"
    )
    image = output.getvalue()
    assert RAM_BYTES < len(image) < 1024**2
    with ZipFile(source, "w") as archive:
        for info, data in entries:
            is_image = info.filename.endswith(".png")
            archive.writestr(
                info,
                image if is_image else data,
                compress_type=ZIP_LZMA if is_image and prepared else ZIP_DEFLATED,
            )
    accepted = await module.accept(
        user_id="alice", upload=uploaded("private.epub", source.read_bytes())
    )
    await module._process_asset(accepted.asset_id)
    source.unlink()
    async with sessions() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
        assert asset.status == "ready", asset.status
        item = await get_source_item_content(db, asset.source_item_id)
        item_id, revision = item.id, item.active_epub_artifact_key
        queries = (
            {
                "source_id": build_epub_source_id(
                    item.detail_json["epub_filename"], 999
                ),
                "path": "封面.png",
                "document_revision": revision,
            },
            {
                "source_id": f"local-book:{item.item_id}:0",
                "path": "cover",
                "document_revision": revision,
            },
        )
    assert not list(store.incoming_root.iterdir())
    assert not list(store.managed_root.rglob("content.epub"))
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(total_bytes=RAM_BYTES, retained_bytes=0)
    opened = forbid_file_fallback(monkeypatch, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(module, files, sessions)),
        base_url="http://test",
    ) as client:
        for query in queries:
            before = len(opened)
            head = await client.head("/api/content/asset", params=query)
            assert head.status_code == 200, head.text
            assert head.content == b"" and int(head.headers["content-length"]) == len(
                image
            )
            assert len(opened) == before
            unchanged = await client.get(
                "/api/content/asset",
                params=query,
                headers={"If-None-Match": head.headers["etag"]},
            )
            assert unchanged.status_code == 304 and len(opened) == before
            response = await client.get("/api/content/asset", params=query)
            assert response.status_code == 200, response.text[:300]
            assert response.content == image and len(opened) == before + 1
            assert response.headers["content-encoding"] == "identity"
            if query["path"] == "cover":
                retention = {"key": f"book-cover/{item_id}/cover", "revision": revision}
                for retained in (head, unchanged, response):
                    assert_retained(retained, **retention, etag=head.headers["etag"])
            else:
                # The compatibility EPUB image path has not opted into retention.
                for ephemeral in (head, unchanged, response):
                    assert_ephemeral(ephemeral)
            assert_released(files)
            foreign = await client.head(
                "/api/content/asset",
                params=query,
                headers={"x-user": "bob", "If-None-Match": head.headers["etag"]},
            )
            assert foreign.status_code == 404 and len(opened) == before + 1
        async with sessions() as db:
            await withdraw_content_entry(db, item_id=item_id, user_id="alice")
            await db.commit()
        before = len(opened)
        for query in queries:
            for method in ("GET", "HEAD"):
                removed = await client.request(
                    method,
                    "/api/content/asset",
                    params=query,
                    headers={"If-None-Match": "*"},
                )
                assert removed.status_code == 404, removed.text
        assert len(opened) == before
    assert_released(files)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["zip", "prepared"])
async def test_comic_large_original_streams_after_ram_refusal_without_native_work(
    publications, tmp_path, monkeypatch, kind
):
    files, sessions, ids, _ = publications
    original_input = comic_fixture.comic_input

    def large_input(path, content_kind, compression):
        source, images = original_input(path, content_kind, compression)
        # Valid PNG plus original trailing bytes crosses the range-helper limit,
        # without making native decoding itself an expensive test fixture.
        images["2.png"] += Random(9).randbytes(8 * 1024**2 + 1)
        with ZipFile(source, "w", compression=compression) as archive:
            for name, payload in images.items():
                archive.writestr(name, payload)
        return source, images

    monkeypatch.setattr(comic_fixture, "comic_input", large_input)
    manifest, images, _ = await comic_fixture._publish(publications, tmp_path, kind)
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        item.detail_json = {**item.detail_json, "storage_mode": "managed"}
        source_id = await db.scalar(
            select(SourceItemUnit.source_id).where(
                SourceItemUnit.source_item_id == item.id
            )
        )
        await db.commit()
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(total_bytes=RAM_BYTES, retained_bytes=0)
    files.workspaces = StorageWorkspaces(
        tmp_path / "requests",
        DiskBudget(tmp_path, total_bytes=20 * 1024**2, min_free_bytes=0),
        files.work,
    )
    opened = forbid_file_fallback(monkeypatch, files, sessions)

    def forbid_pixels(*args, **kwargs):
        raise AssertionError("large original fallback must never allocate image pixels")

    monkeypatch.setattr(
        managed_comic_read.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True
    )
    monkeypatch.setattr(managed_comic_read, "_image_working_bytes", forbid_pixels)
    monkeypatch.setattr(managed_comic_read, "_display_image", forbid_pixels)
    large_index = next(i for i, image in enumerate(images) if len(image) > 8 * 1024**2)
    query = {
        "source_id": source_id,
        "document_revision": manifest.metadata.revision,
        "path": f"pages/{large_index}",
    }
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, files, sessions)),
        base_url="http://test",
    ) as client:
        head = await client.head("/api/content/asset", params=query)
        assert head.status_code == 200, head.text
        assert int(head.headers["content-length"]) == len(images[large_index])
        # Only a bounded directory read is allowed before HEAD, never source/image.
        source_hashes = {manifest.metadata.source_sha256}
        page = manifest.pages[large_index]
        if page.prepared is not None:
            source_hashes.add(page.prepared.sha256)
        assert not any(digest in source_hashes for digest, _ in opened)
        unchanged = await client.get(
            "/api/content/asset",
            params=query,
            headers={"If-None-Match": head.headers["etag"]},
        )
        assert unchanged.status_code == 304
        assert not any(digest in source_hashes for digest, _ in opened)
        response = await client.get("/api/content/asset", params=query)
        assert response.status_code == 200, response.text[:300]
        assert response.content == images[large_index]
        assert sum(digest in source_hashes for digest, _ in opened) == 1
        assert response.headers["content-encoding"] == "identity"
        assert_released(files)
        before = len(opened)
        stale = await client.get(
            "/api/content/asset",
            params={**query, "document_revision": "sha256:" + "f" * 64},
        )
        assert stale.status_code == 409
        foreign = await client.get(
            "/api/content/asset", params=query, headers={"x-user": "bob"}
        )
        assert foreign.status_code == 404
        async with sessions() as db:
            await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
            await db.commit()
        removed = await client.get(
            "/api/content/asset",
            params=query,
            headers={"If-None-Match": head.headers["etag"]},
        )
        assert removed.status_code == 404 and len(opened) == before
    assert_released(files)
