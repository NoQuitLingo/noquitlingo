from __future__ import annotations

from fastapi import HTTPException, Response
import pytest

from app.api.routers.content_interfaces import audiobook
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.audiobook.audiobook_playback_token_service import (
    create_audiobook_playback_token,
)
from tests.helpers.content_upload_fixtures import create_content_upload_runtime


class _ManagedProvider:
    def __init__(self, catalog=None):
        self.catalog = list(catalog or [])

    @staticmethod
    def is_managed_book_id(book_id: str) -> bool:
        return str(book_id).startswith("managed-")

    def list_audiobooks(self, *, include_managed: bool = True):
        if include_managed:
            return list(self.catalog)
        return [item for item in self.catalog if not item.get("managed")]


async def _seed_asset(runtime, asset_id: str, *, status: str) -> None:
    async with runtime.session_factory() as db:
        db.add(
            ContentUploadAsset(
                id=asset_id,
                sha256=("a" if status == "ready" else "b") * 64,
                content_kind="audiobook",
                format="audiobook",
                media_type="application/vnd.lumoralingo.audiobook+json",
                size_bytes=1,
                status=status,
            )
        )
        await db.commit()


@pytest.mark.asyncio
async def test_catalog_only_exposes_ready_managed_books_to_authenticated_users(
    tmp_path, monkeypatch
):
    runtime = await create_content_upload_runtime(tmp_path)
    ready_id = "12345678-1234-4567-89ab-123456789abc"
    processing_id = "22345678-1234-4567-89ab-123456789abc"
    await _seed_asset(runtime, ready_id, status="ready")
    await _seed_asset(runtime, processing_id, status="indexing")
    provider = _ManagedProvider(
        [
            {"id": "operator", "managed": False},
            {"id": f"managed-{ready_id}", "managed": True, "_private": "x"},
            {"id": f"managed-{processing_id}", "managed": True},
        ]
    )
    monkeypatch.setattr(audiobook, "get_audiobook_provider", lambda: provider)
    try:
        anonymous = await audiobook.list_audiobooks(
            response=Response(),
            user_id=None,
            session_factory=runtime.session_factory,
        )
        response = Response()
        authenticated = await audiobook.list_audiobooks(
            response=response,
            user_id="account-1",
            session_factory=runtime.session_factory,
        )

        assert anonymous == [{"id": "operator", "managed": False}]
        assert [item["id"] for item in authenticated] == [
            "operator",
            f"managed-{ready_id}",
        ]
        assert "_private" not in authenticated[1]
        assert response.headers["cache-control"] == "private, no-store"
        assert "Authorization" in response.headers["vary"]
    finally:
        await runtime.close()


@pytest.mark.asyncio
async def test_managed_media_token_requires_asset_to_remain_ready(tmp_path):
    runtime = await create_content_upload_runtime(tmp_path)
    asset_id = "12345678-1234-4567-89ab-123456789abc"
    book_id = f"managed-{asset_id}"
    await _seed_asset(runtime, asset_id, status="ready")
    provider = _ManagedProvider()
    token, _expires_at = create_audiobook_playback_token(
        book_id=book_id,
        purpose="audio",
        track_index=0,
    )
    try:
        await audiobook._require_managed_media_access(
            provider=provider,
            session_factory=runtime.session_factory,
            book_id=book_id,
            user_id=None,
            media_token=token,
            purpose="audio",
            track=0,
        )
        async with runtime.session_factory() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            asset.status = "removed"
            await db.commit()

        with pytest.raises(HTTPException) as removed:
            await audiobook._require_managed_media_access(
                provider=provider,
                session_factory=runtime.session_factory,
                book_id=book_id,
                user_id=None,
                media_token=token,
                purpose="audio",
                track=0,
            )
        assert removed.value.status_code == 404
    finally:
        await runtime.close()
