# ruff: noqa: F811 -- shared parameterized fixture owners
"""Actual upload and PDF product routes against local/fake-S3 and SQLite/PG."""

from types import SimpleNamespace

from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient
import pytest

from app.api.deps.auth import get_current_user_id, get_current_user_access
from app.api.security.auth_deps import get_current_user_id_with_access_or_refresh
from app.api.routers.content_interfaces import content_bundle, content_uploads
from app.app_factory import register_exception_handlers
from app.core.db import get_async_session_factory, get_db
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.core.content_publications import withdraw_content_entry
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_reading_upload import reading_upload, book_input  # noqa: F401

pytestmark = pytest.mark.integration


def product_app(module, files, sessions):
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(content_uploads.router)
    app.include_router(content_bundle.router)
    app.state.content_upload_module = module
    app.state.content_runtime = SimpleNamespace(files=files)

    async def user(request: Request):
        return request.headers.get("x-user", "alice")

    async def db():
        async with sessions() as session:
            yield session

    async def access(request: Request):
        return SimpleNamespace(user_id=await user(request), is_admin_or_local=False)

    app.dependency_overrides[get_current_user_access] = access
    app.dependency_overrides[get_current_user_id] = user
    app.dependency_overrides[get_current_user_id_with_access_or_refresh] = user
    app.dependency_overrides[get_db] = db
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    return app


@pytest.mark.asyncio
async def test_uploaded_pdf_metadata_and_byte_routes_never_need_original_or_snapshot(
    reading_upload, tmp_path, monkeypatch
):
    module, files, sessions, store, provider = reading_upload
    app = product_app(module, files, sessions)
    payload = book_input(tmp_path, "pdf")
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        accepted = await client.post(
            "/api/content/uploads",
            files={"file": ("private.pdf", payload, "application/pdf")},
        )
        assert accepted.status_code == 202, accepted.text
        asset_id = accepted.json()["asset_id"]
        await module._process_asset(asset_id)
        async with sessions() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            assert asset.status == "ready"
            item_id = asset.source_item_id
        ready = await client.get(f"/api/content/uploads/{accepted.json()['upload_id']}")
        assert ready.status_code == 200, ready.text
        source_id = f"pdf:{ready.json()['item_id']}:0"
        assert not list(store.incoming_root.iterdir())
        assert not list(store.managed_root.rglob("content.pdf"))

        def forbidden(*args, **kwargs):
            raise AssertionError(
                "managed ordinary PDF reads must not hash, snapshot or materialize the source"
            )

        monkeypatch.setattr(files, "materialize", forbidden)
        monkeypatch.setattr(content_bundle, "acquire_verified_pdf_snapshot", forbidden)
        monkeypatch.setattr(
            "app.services.content_providers.pdf.provider.acquire_verified_pdf_snapshot",
            forbidden,
        )
        monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
        opens = []
        original_open = files.storage.open_read

        def checked_open(receipt, **kwargs):
            assert sessions.kw["bind"].pool.checkedout() == 0
            opens.append((receipt, kwargs))
            return original_open(receipt, **kwargs)

        monkeypatch.setattr(files.storage, "open_read", checked_open)
        query = {"source_id": source_id, "path": "document"}
        provider.calls.clear()
        head = await client.head("/api/content/asset", params=query)
        assert head.status_code == 200, head.text
        assert head.content == b"" and int(head.headers["content-length"]) == len(
            payload
        )
        assert not opens and not provider.calls
        unchanged = await client.get(
            "/api/content/asset",
            params=query,
            headers={"If-None-Match": head.headers["etag"]},
        )
        assert unchanged.status_code == 304 and not opens and not provider.calls
        partial = await client.get(
            "/api/content/asset", params=query, headers={"Range": "bytes=2-14"}
        )
        assert partial.status_code == 206 and partial.content == payload[2:15]
        assert len(opens) == 1
        assert opens[0][1] == {"start": 2, "end": 14}
        metadata = await client.get(
            "/api/content/bundle", params={"source_id": source_id}
        )
        assert metadata.status_code == 200, metadata.text
        bundle = metadata.json()
        assert bundle["metadata"]["page_count"] == 1
        assert bundle["metadata"]["document_asset_path"] == "document"
        assert bundle["metadata"]["document_revision"].startswith("sha256:")
        assert "private.pdf" not in metadata.text
        source_opens = len(opens)
        repeated = await client.get(
            "/api/content/bundle", params={"source_id": source_id}
        )
        assert repeated.json() == bundle
        assert len(opens) == source_opens
        foreign = await client.get(
            "/api/content/asset", params=query, headers={"x-user": "bob"}
        )
        assert foreign.status_code == 404
        stale = await client.get(
            "/api/content/asset",
            params={**query, "document_revision": "sha256:" + "f" * 64},
        )
        assert stale.status_code == 409
        async with sessions() as db:
            await withdraw_content_entry(db, item_id=item_id, user_id="alice")
            await db.commit()
        before = len(opens)
        for method, endpoint, extra in [
            ("GET", "/api/content/bundle", {}),
            ("HEAD", "/api/content/asset", {}),
            ("GET", "/api/content/asset", {"If-None-Match": head.headers["etag"]}),
            ("GET", "/api/content/asset", {"Range": "bytes=0-4"}),
        ]:
            denied = await client.request(method, endpoint, params=query, headers=extra)
            assert denied.status_code == 404
        assert len(opens) == before


@pytest.mark.asyncio
async def test_explicit_pdf_text_and_thumbnail_work_uses_one_managed_lease(
    reading_upload, tmp_path, monkeypatch
):
    from tests.integration.test_managed_reading_upload import uploaded

    module, files, sessions, _, _ = reading_upload
    accepted = await module.accept(
        user_id="alice", upload=uploaded("doc.pdf", book_input(tmp_path, "pdf"))
    )
    await module._process_asset(accepted.asset_id)
    ready = await module.get(user_id="alice", upload_id=accepted.upload_id)
    source_id = f"pdf:{ready.item_id}:0"

    def no_snapshot(*args, **kwargs):
        raise AssertionError(
            "immutable managed local paths must not be copied into another snapshot"
        )

    monkeypatch.setattr(
        "app.services.content_providers.pdf.provider.acquire_verified_pdf_snapshot",
        no_snapshot,
    )
    app = product_app(module, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        text = await client.get(
            "/api/content/bundle",
            params={
                "source_id": source_id,
                "include_text_layer": "true",
                "text_layer_min_page": 0,
                "text_layer_max_page": 0,
            },
        )
        assert text.status_code == 200, text.text
        image = await client.get(
            "/api/content/asset",
            params={"source_id": source_id, "path": "page-thumbnails/v1/0"},
        )
        assert image.status_code == 200, image.text
        assert image.headers["content-type"] == "image/webp"
        assert image.content[:4] == b"RIFF"
        assert image.headers["cache-control"] == "private, no-store"
        invalid = await client.get(
            "/api/content/asset", params={"source_id": source_id, "path": "pages/99999"}
        )
        assert invalid.status_code == 400
    assert files._readers == {}
    assert all(not entry.users for entry in files.materializations._entries.values())
