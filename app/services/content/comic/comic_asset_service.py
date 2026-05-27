from __future__ import annotations

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, SourceItem
from app.services.content.comic.comic_content_indexer import BUILTIN_VISUAL_READING_SOURCE_ID
from app.services.content.comic.comic_cover_service import get_comic_cover_thumbnail_asset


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
