# ruff: noqa: F811 -- shared parameterized SQL/byte fixtures
"""Private shelf covers work after all received/prepared files are deleted."""

import hashlib
from io import BytesIO
from urllib.parse import urlencode

from httpx import ASGITransport, AsyncClient
from PIL import Image
import pytest

from app.api.routers.content_interfaces import content_bundle
from app.models.content.content_orm import SourceItem
from app.services.content.core.content_publications import (
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.core.cover_resource_service import build_shelf_cover_resource
from app.services.content_providers.pdf.provider import PdfProvider
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_reading_upload import (
    reading_upload,  # noqa: F401
    book_input,
    uploaded,
)
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["epub", "pdf"])
async def test_prepared_shelf_covers_are_receipt_only_and_always_authorized(
    reading_upload, tmp_path, monkeypatch, kind
):
    module, files, sessions, store, _ = reading_upload
    payload = book_input(tmp_path, kind)
    accepted = await module.accept(
        user_id="alice", upload=uploaded(f"private.{kind}", payload)
    )
    await module._process_asset(accepted.asset_id)
    ready = await module.get(user_id="alice", upload_id=accepted.upload_id)
    assert ready.status == "ready", ready.error
    # book_input writes an EPUB fixture, but builds PDFs entirely in memory.
    if kind == "epub":
        (tmp_path / "private-filename.epub").unlink()
    assert not list(store.incoming_root.iterdir())
    assert not list(files.workspaces.root.iterdir())
    async with sessions() as db:
        item = await db.get(SourceItem, ready.source_item_id)
        shelf = build_shelf_cover_resource(item, include_cover=True)
        version_query = urlencode({"v": shelf.version})
        assert shelf.thumbnail_url == (
            f"/api/content/delivery/cover/{item.id}/cover-thumb?{version_query}"
        )
        assert shelf.image_url == (
            f"/api/content/delivery/cover/{item.id}/cover-large?{version_query}"
        )
        snapshots = {
            key: await resolve_content_resource(
                db, user_id="alice", item_id=item.id, resource_key=key
            )
            for key in ("cover", "cover-thumb", "cover-large")
        }
        source_id = f"local-book:{item.item_id}:0"

    calls = []
    original = files.storage.open_read

    def checked(receipt, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        calls.append((receipt.sha256, kwargs))
        return original(receipt, **kwargs)

    def forbidden(*args, **kwargs):
        pytest.fail("managed cover read reopened a source, rasterized, or scanned")

    monkeypatch.setattr(files.storage, "open_read", checked)
    monkeypatch.setattr(files, "materialize", forbidden)
    monkeypatch.setattr(content_bundle, "get_local_book_cover_asset", forbidden)
    monkeypatch.setattr(PdfProvider, "render_input_cover", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    app = product_app(module, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for key, snapshot in snapshots.items():
            query = {
                "source_id": source_id,
                "path": key,
                "document_revision": snapshot.revision,
            }
            before = len(calls)
            head = await client.head("/api/content/asset", params=query)
            assert head.status_code == 200 and not head.content, head.text
            assert len(calls) == before  # Cold HEAD reads no directory or pixels.
            response = await client.get("/api/content/asset", params=query)
            assert response.status_code == 200, response.text
            assert int(head.headers["content-length"]) == len(response.content)
            assert response.headers["cache-control"] == "private, max-age=0"
            assert response.headers["x-noquitlingo-local-retention"] == "v1"
            assert (
                response.headers["x-noquitlingo-content-revision"] == snapshot.revision
            )
            with Image.open(BytesIO(response.content)) as image:
                if key != "cover":
                    assert image.format == "WEBP"
                    assert image.width <= 768 and image.height <= 1152
            if snapshot.resource.delivery.kind == "object":
                assert (
                    hashlib.sha256(response.content).hexdigest()
                    == snapshot.object_sha256
                )
                assert [digest for digest, _ in calls[before:]] == [
                    snapshot.object_sha256
                ]
                after = len(calls)
                unchanged = await client.get(
                    "/api/content/asset",
                    params=query,
                    headers={"If-None-Match": response.headers["etag"]},
                )
                assert unchanged.status_code == 304
                assert len(calls) == after
            after = len(calls)
            for method in ("GET", "HEAD"):
                foreign = await client.request(
                    method,
                    "/api/content/asset",
                    params=query,
                    headers={"x-user": "bob", "If-None-Match": "*"},
                )
                assert foreign.status_code == 404
                assert len(calls) == after
        before = len(calls)
        stale = await client.get(
            "/api/content/asset",
            params={
                "source_id": source_id,
                "path": "cover-thumb",
                "document_revision": "stale",
            },
        )
        assert stale.status_code == 409
        invalid = await client.get(
            "/api/content/asset",
            params={"source_id": source_id, "path": "../../private"},
        )
        assert invalid.status_code == 404
        async with sessions() as db:
            await withdraw_content_entry(db, item_id=item.id, user_id="alice")
            await db.commit()
        for method in ("GET", "HEAD"):
            for key in snapshots:
                removed = await client.request(
                    method,
                    "/api/content/asset",
                    params={"source_id": source_id, "path": key},
                    headers={"If-None-Match": "*"},
                )
                assert removed.status_code == 404
        assert len(calls) == before
    assert not files._readers and files.read_cache._users == 0
    assert files.workspaces.budget.used_bytes == 0
