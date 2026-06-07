from __future__ import annotations

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, SourceItem
from app.services.content.comic.comic_content_indexer import BUILTIN_VISUAL_READING_SOURCE_ID
from app.services.content.comic.comic_cover_service import get_comic_cover_thumbnail_asset


def _indexed_filename_from_detail(detail: object) -> str | None:
    if not isinstance(detail, dict):
        return None
    index_status = detail.get("index_status")
    if index_status in {"unreadable", "failed"}:
        return None
    filename = detail.get("filename")
    if isinstance(filename, str) and filename.strip():
        return filename.strip()
    return None


async def resolve_indexed_comic_filename(
    db: AsyncSession,
    *,
    item_id: str,
    provider,
) -> str | None:
    if not hasattr(db, "execute"):
        return None
    result = await db.execute(
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .where(SourceItem.item_id == item_id)
        .where(SourceItem.item_type == "comic_book")
        .where(SourceItem.status == "active")
        .limit(1)
    )
    item = result.scalar_one_or_none()
    if item is None:
        return None

    filename = _indexed_filename_from_detail(item.detail_json)
    if filename is None:
        return None

    resolved = await run_in_threadpool(
        provider.repository.resolve_scoped_filepath,
        filename,
    )
    if resolved is None:
        return None
    return filename


async def get_indexed_comic_cover_thumbnail_asset(
    db: AsyncSession,
    *,
    item_id: str,
) -> tuple[bytes, str] | None:
    result = await db.execute(
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .where(SourceItem.item_id == item_id)
        .where(SourceItem.status == "active")
        .limit(1)
    )
    item = result.scalar_one_or_none()
    if item is None:
        return None

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    cover = detail.get("cover")
    cover_metadata = cover if isinstance(cover, dict) else None
    return await run_in_threadpool(get_comic_cover_thumbnail_asset, cover_metadata)
