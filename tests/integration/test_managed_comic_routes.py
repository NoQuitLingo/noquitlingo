# ruff: noqa: F811 -- shared parameterized fixture owners
"""Existing Comic product endpoints use private managed maps, not source archives."""

import hashlib
from urllib.parse import quote

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import select

from app.models.content.content_orm import SourceItemUnit
from app.services.content.comic import managed_comic_read
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.integration.test_comic_managed_read import (
    library_database,  # noqa: F401
    _publish,
    _guard_io,
)  # noqa: F401
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database as shared_database  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_managed_comic_bundle_and_images_through_live_product_routes(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    files.workspaces = await files.work.run(
        StorageWorkspaces,
        tmp_path / "scratch",
        DiskBudget(tmp_path, total_bytes=128 * 1024**2, min_free_bytes=0),
        files.work,
    )
    manifest, images, expected_bundle = await _publish(publications, tmp_path)
    # The legacy oracle has no managed transport hints. These small PNG originals
    # advertise exact item/page/revision URLs in addition to unchanged metadata.
    expected_metadata = {
        **expected_bundle["metadata"],
        "image_delivery_urls": {
            f"pages/{index}": (
                f"/api/content/delivery/image/{ids[1]}/pages/{index}"
                f"?revision={quote(manifest.metadata.revision, safe='')}"
            )
            for index in range(len(images))
        },
    }
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        item.detail_json = {**item.detail_json, "storage_mode": "managed"}
        source_id = await db.scalar(
            select(SourceItemUnit.source_id).where(
                SourceItemUnit.source_item_id == item.id
            )
        )
        await db.commit()
    calls = _guard_io(publications, monkeypatch)
    monkeypatch.setattr(
        managed_comic_read.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", False
    )
    app = product_app(None, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {
            "source_id": source_id,
            "document_revision": manifest.metadata.revision,
        }
        response = await client.get("/api/content/bundle", params=query)
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["metadata"] == expected_metadata
        assert result["title"] == expected_bundle["title"]
        assert response.headers["cache-control"] == "private, no-store"
        assert [operation for operation, _, _ in calls] == ["range", "stream"]
        # The range helper opens one underlying stream for that same directory.
        assert calls[0][1] == calls[1][1] != manifest.metadata.source_sha256
        for n, image in enumerate(images):
            page = {**query, "path": f"pages/{n}"}
            response = await client.get("/api/content/asset", params=page)
            assert response.status_code == 200, response.text
            assert response.content == image
            before = len(calls)
            head = await client.head("/api/content/asset", params=page)
            assert head.status_code == 200 and not head.content
            assert int(head.headers["content-length"]) == len(image)
            assert len(calls) == before  # Warm compressed bytes, no source re-open.
        original = {**query, "path": "pages/0", "original": True}
        url = "/api/content/asset"
        with monkeypatch.context() as patch:
            patch.setattr(
                managed_comic_read.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True
            )
            patch.setattr(
                managed_comic_read,
                "_display_image",
                lambda *_args, **_kwargs: (b"display", "image/webp"),
            )
            display = await client.get(url, params={**query, "path": "pages/0"})
            assert display.content == b"display"
            assert "x-content-original-revision" not in display.headers
            headers = {"If-None-Match": display.headers["etag"], "Range": "bytes=0-4"}
            page = await client.get(url, params=original, headers=headers)
            assert page.status_code == 200 and page.content == images[0]
            assert page.headers["cache-control"] == "private, no-store"
            assert (
                page.headers["x-content-original-revision"]
                == query["document_revision"]
            )
            assert "x-noquitlingo-content-key" not in page.headers
            head = await client.head(url, params=original)
            assert head.status_code == 200 and not head.content
            assert int(head.headers["content-length"]) == len(images[0])
            patch.setattr(managed_comic_read, "_DEVICE_PAGE_PIXELS", 1)
            too_large = await client.get(url, params=original)
            assert too_large.status_code == 413
            assert "x-content-original-revision" not in too_large.headers
            patch.setattr(
                managed_comic_read.settings, "COMIC_ARCHIVE_MAX_PAGE_BYTES", 1
            )
            assert (await client.get(url, params=original)).status_code == 413
        for key, image in manifest.metadata.cover_variants.images():
            cover_query = {**query, "path": key}
            before = len(calls)
            head = await client.head("/api/content/asset", params=cover_query)
            assert head.status_code == 200 and not head.content
            assert int(head.headers["content-length"]) == image.size_bytes
            assert len(calls) == before  # Cold cover HEAD is SQL metadata only.
            cover = await client.get("/api/content/asset", params=cover_query)
            assert cover.status_code == 200, cover.text
            assert cover.headers["content-type"] == "image/webp"
            assert hashlib.sha256(cover.content).hexdigest() == image.sha256
            assert calls[before:] == [
                ("stream", image.sha256, {"start": None, "end": None})
            ]
            before = len(calls)
            unchanged = await client.get(
                "/api/content/asset",
                params=cover_query,
                headers={"If-None-Match": cover.headers["etag"]},
            )
            assert unchanged.status_code == 304 and len(calls) == before
        before = len(calls)
        for override, status in [
            ({"document_revision": ""}, 422),
            ({"document_revision": "sha256:" + "F" * 64}, 422),
            ({"document_revision": "sha256:" + "f" * 64}, 409),
            ({"path": "cover"}, 400),
            ({"path": "pages/00"}, 400),
            ({"source_id": "pdf:opaque:0"}, 400),
        ]:
            invalid = await client.get(url, params={**original, **override})
            assert invalid.status_code == status
            assert "x-content-original-revision" not in invalid.headers
        assert (
            await client.get(url, params=original, headers={"x-user": "bob"})
        ).status_code == 404
        for endpoint in ("/api/content/bundle", "/api/content/asset"):
            stale = await client.get(
                endpoint,
                params={
                    **query,
                    "document_revision": "sha256:" + "f" * 64,
                    "path": "pages/0",
                },
            )
            assert stale.status_code == 409
            foreign = await client.get(
                endpoint, params={**query, "path": "pages/0"}, headers={"x-user": "bob"}
            )
            assert foreign.status_code == 404
        invalid = await client.get(
            "/api/content/asset", params={**query, "path": "../../private"}
        )
        assert invalid.status_code == 400
        missing = await client.get(
            "/api/content/asset", params={**query, "path": "pages/9999"}
        )
        assert missing.status_code == 404
        assert len(calls) == before
        async with sessions() as db:
            await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
            await db.commit()
        assert (await client.get(url, params=original)).status_code == 404
        for method, endpoint in (
            ("GET", "/api/content/bundle"),
            ("GET", "/api/content/asset"),
            ("HEAD", "/api/content/asset"),
        ):
            removed = await client.request(
                method, endpoint, params={**query, "path": "pages/0"}
            )
            assert removed.status_code == 404, removed.text
        for method in ("GET", "HEAD"):
            for key in ("cover-thumb", "cover-large"):
                removed = await client.request(
                    method,
                    "/api/content/asset",
                    params={**query, "path": key},
                    headers={"If-None-Match": "*"},
                )
                assert removed.status_code == 404
        assert len(calls) == before
    assert not files.workspaces._owned and files.workspaces.budget.used_bytes == 0
    assert not files._readers and files.read_cache._users == 0
    assert files.read_cache.used_bytes == files.read_cache._retained
