from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi import FastAPI, Header
from httpx import ASGITransport, AsyncClient
from pypdf import PdfWriter
from sqlalchemy import func, select

from app.api.routers.content_interfaces import content_uploads as upload_router
from app.api.routers.content_interfaces import library_entries as entry_router
from app.api.security.auth_deps import UserAccessContext
from app.app_factory import register_exception_handlers
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
)
from app.models.orm import ContentSource, SourceItem, SourceItemUnit, LibraryEntry
from app.services.content.subscription.source_subscription_service import (
    BUILTIN_READING_SOURCE_ID,
)
from app.services.content.upload import quota
from app.services.content.upload.validation import validate_upload_file
from app.services.policy.contract import Policies, UploadLimits
from tests.helpers.content_upload_fixtures import create_content_upload_runtime
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)

pytestmark = pytest.mark.integration


def _write_pdf(path: Path, *, title: str = "Uploaded PDF") -> Path:
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    writer.add_metadata({"/Title": title})
    with path.open("wb") as stream:
        writer.write(stream)
    return path


async def _poll_upload(
    client: AsyncClient,
    upload_id: str,
    *,
    user: str,
    expected: set[str],
    timeout: float = 5.0,
) -> dict:
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        response = await client.get(
            f"/api/content/uploads/{upload_id}",
            headers={"X-Test-User": user},
        )
        assert response.status_code == 200, response.text
        payload = response.json()
        if payload["status"] in expected:
            return payload
        if asyncio.get_running_loop().time() >= deadline:
            raise AssertionError(
                f"upload did not reach {sorted(expected)}; "
                f"last status was {payload['status']}"
            )
        await asyncio.sleep(0.02)


@pytest.fixture
async def upload_api(tmp_path):
    # Status polls can legitimately queue behind the background indexer's SQL.
    # Use the production checkout budget without changing the size-one pool.
    runtime = await create_content_upload_runtime(tmp_path, pool_timeout=5.0)

    async def validate(path, original_filename):
        return await asyncio.to_thread(
            validate_upload_file,
            path,
            original_filename=original_filename,
        )

    async def index_uploads():
        async with runtime.session_factory() as db:
            source = await db.scalar(
                select(ContentSource).where(
                    ContentSource.source_id == BUILTIN_READING_SOURCE_ID
                )
            )
            if source is None:
                source = ContentSource(
                    source_id=BUILTIN_READING_SOURCE_ID,
                    source_type="reading",
                    title="Local Reading Library",
                    detail_json={"provider": "builtin_local"},
                    status="active",
                )
                db.add(source)
                await db.flush()

            assets = list(
                (
                    await db.scalars(
                        select(ContentUploadAsset).where(
                            ContentUploadAsset.status == "indexing"
                        )
                    )
                ).all()
            )
            for asset in assets:
                item = await db.scalar(
                    select(SourceItem)
                    .where(SourceItem.source_db_id == source.id)
                    .where(SourceItem.checksum == f"sha256:{asset.sha256}")
                )
                if item is not None:
                    continue
                item_id = f"managed-{asset.id}"
                detail = {
                    "index_status": "indexed",
                    "source_format": asset.format,
                    "ingest_origin": "user_upload",
                    "upload_asset_sha256": asset.sha256,
                    "library_rel_path": asset.storage_rel_path,
                }
                if asset.format == "pdf":
                    detail["indexed_pdf_revision"] = f"sha256:{asset.sha256}"
                item = SourceItem(
                    source_db_id=source.id,
                    item_id=item_id,
                    title=asset.public_title or "Uploaded document",
                    item_type="book",
                    size_bytes=asset.size_bytes,
                    checksum=f"sha256:{asset.sha256}",
                    active_epub_artifact_key=(
                        f"artifact-{asset.id}" if asset.format != "pdf" else None
                    ),
                    status="processing",
                    capabilities_json={"reading": "native"},
                    detail_json=detail,
                    resources_json={},
                )
                db.add(item)
                await db.flush()
                db.add(
                    SourceItemUnit(
                        source_item_id=item.id,
                        source_id=f"{asset.format}:{item_id}:0",
                        source_type=asset.format,
                        unit_index=0,
                        title="Unit 1",
                        progress_unit=("sentence" if asset.format != "pdf" else "page"),
                        progress_total=1,
                        status="active",
                    )
                )
            await db.commit()
        return {"status": "completed"}

    module = runtime.module(
        validation_runner=validate,
        index_runner=index_uploads,
        schedule_background=True,
    )
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(upload_router.router)
    app.include_router(entry_router.router)
    app.dependency_overrides[entry_router.get_async_session_factory] = lambda: (
        runtime.session_factory
    )

    async def current_user_id(
        x_test_user: str = Header(default="user-a", alias="X-Test-User"),
    ) -> str:
        return x_test_user

    async def current_user_access(
        x_test_user: str = Header(default="user-a", alias="X-Test-User"),
        x_test_admin: bool = Header(default=False, alias="X-Test-Admin"),
    ) -> UserAccessContext:
        return UserAccessContext(
            user_id=x_test_user,
            is_admin_or_local=x_test_admin,
        )

    app.dependency_overrides[upload_router.get_current_user_id] = current_user_id
    app.dependency_overrides[upload_router.get_current_user_access] = (
        current_user_access
    )
    app.dependency_overrides[upload_router.get_content_upload_module] = lambda: module

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            yield client, runtime, module
    finally:
        await module.shutdown()
        await runtime.close()


@pytest.mark.asyncio
async def test_epub_pdf_dedup_private_inclusion_and_account_removal(
    upload_api, tmp_path
):
    client, runtime, _module = upload_api
    epub_path = write_epub_fixture(
        tmp_path / "upload.epub",
        EpubFixtureSpec(
            title="Uploaded EPUB",
            documents=[
                EpubDocument(
                    item_id=f"chapter-{index}",
                    href=f"Text/chapter-{index}.xhtml",
                    title=f"Chapter {index + 1}",
                    body=(
                        f"<h1>Chapter {index + 1}</h1>"
                        f"<p>Sentence {index + 1}A is stable. "
                        f"Sentence {index + 1}B provides context. "
                        f"Sentence {index + 1}C completes this learning unit.</p>"
                    ),
                )
                for index in range(3)
            ],
        ),
    )
    pdf_path = _write_pdf(tmp_path / "upload.pdf")

    epub_response = await client.post(
        "/api/content/uploads",
        headers={"X-Test-User": "user-a"},
        files={
            "file": (
                "private-name.epub",
                epub_path.read_bytes(),
                "application/octet-stream",
            )
        },
    )
    assert epub_response.status_code == 202, epub_response.text
    epub_ready = await _poll_upload(
        client,
        epub_response.json()["upload_id"],
        user="user-a",
        expected={"ready", "failed"},
    )
    assert epub_ready["status"] == "ready", epub_ready
    assert epub_ready["title"] == "Uploaded EPUB"
    assert epub_ready["item_id"]

    pdf_response = await client.post(
        "/api/content/uploads",
        headers={"X-Test-User": "user-a"},
        files={"file": ("private-name.pdf", pdf_path.read_bytes(), "text/plain")},
    )
    assert pdf_response.status_code == 202, pdf_response.text
    pdf_ready = await _poll_upload(
        client,
        pdf_response.json()["upload_id"],
        user="user-a",
        expected={"ready", "failed"},
    )
    assert pdf_ready["status"] == "ready", pdf_ready
    assert pdf_ready["title"] == "Uploaded PDF"

    duplicate = await client.post(
        "/api/content/uploads",
        headers={"X-Test-User": "user-b"},
        files={"file": ("renamed.epub", epub_path.read_bytes())},
    )
    assert duplicate.status_code == 200, duplicate.text
    assert duplicate.json()["status"] == "ready"
    assert duplicate.json()["reused"] is True
    assert duplicate.json()["asset_id"] == epub_ready["asset_id"]
    assert duplicate.json()["upload_id"] != epub_ready["upload_id"]

    hidden = await client.get(
        f"/api/content/uploads/{epub_ready['upload_id']}",
        headers={"X-Test-User": "user-b"},
    )
    assert hidden.status_code == 404

    history_a = await client.get(
        "/api/content/uploads",
        headers={"X-Test-User": "user-a"},
    )
    history_b = await client.get(
        "/api/content/uploads",
        headers={"X-Test-User": "user-b"},
    )
    assert {item["format"] for item in history_a.json()["items"]} == {
        "epub",
        "pdf",
    }
    assert len(history_b.json()["items"]) == 1

    denied = await client.delete(
        f"/api/content/uploads/assets/{epub_ready['asset_id']}",
        headers={"X-Test-User": "user-a"},
    )
    assert denied.status_code == 404
    removal_path = f"/api/content/library-entries/reading/{epub_ready['item_id']}"
    assert (
        await client.delete(
            removal_path, headers={"X-Test-User": "operator", "X-Test-Admin": "true"}
        )
    ).status_code == 404
    removed = await client.delete(removal_path, headers={"X-Test-User": "user-a"})
    assert removed.status_code == 200, removed.text
    assert removed.json()["status"] == "removed"
    assert removed.json()["learning_data_retained"] is True
    assert removed.headers["cache-control"] == "private, no-store"
    repeated = await client.delete(removal_path, headers={"X-Test-User": "user-a"})
    assert repeated.json() == removed.json()

    removed_status = await client.get(
        f"/api/content/uploads/{epub_ready['upload_id']}",
        headers={"X-Test-User": "user-a"},
    )
    assert (
        removed_status.json()["status"] == "ready"
    )  # Claim history is not permission.

    async with runtime.session_factory() as db:
        assert await db.scalar(select(func.count(ContentUploadAsset.id))) == 2
        assert await db.scalar(select(func.count(ContentUploadClaim.id))) == 3
        removed_item = await db.get(SourceItem, epub_ready["source_item_id"])
        assert removed_item is not None
        assert (
            removed_item.status == "active"
        )  # Shared content is not globally retired.
        states = dict(
            (
                await db.execute(
                    select(LibraryEntry.user_id, LibraryEntry.status).where(
                        LibraryEntry.source_item_id == epub_ready["source_item_id"]
                    )
                )
            ).all()
        )
        assert states == {"user-a": "removed", "user-b": "active"}
    assert len(list(runtime.store.managed_root.rglob("content.epub"))) == 1
    assert len(list(runtime.store.managed_root.rglob("content.pdf"))) == 1


@pytest.mark.asyncio
async def test_monthly_reading_counts_only_new_inclusions_across_utc_months(
    upload_api, tmp_path, monkeypatch
):
    client, _, owner = upload_api
    pdf = _write_pdf(tmp_path / "upload.pdf").read_bytes()
    now = datetime(2025, 12, 31, 23, 59, tzinfo=UTC)
    monkeypatch.setattr(quota, "utc_now", lambda: now)

    class Provider:
        def upload_limits(self, *, actor_id, content_kind):
            return UploadLimits(max_per_month=1, max_bytes=len(pdf))

    monkeypatch.setattr(owner, "_policies", Policies(uploads=Provider()))

    async def send(data, user="alice"):
        return await client.post(
            "/api/content/uploads",
            headers={"X-Test-User": user},
            files={"file": ("test.pdf", data)},
        )

    assert (await send(pdf + b" ")).status_code == 413
    invalid = await send(b"not a pdf")
    await _poll_upload(
        client, invalid.json()["upload_id"], user="alice", expected={"failed"}
    )
    uploaded = await send(pdf)
    ready = await _poll_upload(
        client, uploaded.json()["upload_id"], user="alice", expected={"ready"}
    )
    assert (await send(pdf)).status_code == 200
    assert (await send(pdf, "bob")).status_code == 200
    assert (await send(b"second", "bob")).status_code == 429

    removed = await client.delete(
        f"/api/content/library-entries/reading/{ready['item_id']}",
        headers={"X-Test-User": "alice"},
    )
    assert removed.status_code == 200
    refused = await send(b"second")
    assert refused.status_code == 429
    assert refused.json()["error"] == "content.upload.monthly.limit"
    assert (await send(pdf)).status_code == 200

    now = datetime(2026, 1, 1, tzinfo=UTC)
    assert (await send(pdf)).status_code == 200  # already in this account's library
    another = _write_pdf(tmp_path / "another.pdf", title="Other").read_bytes()
    admitted = await send(another)
    assert admitted.status_code == 202
    await _poll_upload(
        client, admitted.json()["upload_id"], user="alice", expected={"ready"}
    )
    assert (await send(pdf)).status_code == 200  # duplicate with no slots left


@pytest.mark.asyncio
async def test_invalid_upload_fails_closed_without_published_bytes(upload_api):
    client, runtime, _module = upload_api

    response = await client.post(
        "/api/content/uploads",
        headers={"X-Test-User": "user-a"},
        files={"file": ("broken.epub", b"not an epub")},
    )
    assert response.status_code == 202, response.text

    failed = await _poll_upload(
        client,
        response.json()["upload_id"],
        user="user-a",
        expected={"ready", "failed"},
    )
    assert failed["status"] == "failed"
    assert failed["error"] == {
        "code": "content_upload.format_mismatch",
        "retryable": False,
    }
    assert list(runtime.store.managed_root.rglob("content.*")) == []
    assert list(runtime.store.incoming_root.glob("*.part")) == []
