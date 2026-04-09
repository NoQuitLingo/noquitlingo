from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.orm import ContentProgressCursor
from app.services.content.continue_items_service import (
    build_continue_items,
    sort_continue_items,
)
from app.services.core.cache_service import cache_service

router = APIRouter()


def _is_missing_cursor_table_error(exc: Exception) -> bool:
    text = str(exc)
    return "content_progress_cursors" in text and (
        "does not exist" in text
        or "UndefinedTableError" in text
        or "undefined table" in text.lower()
    )


@router.get("/api/content/continue")
async def get_continue_items(
    limit: int = 5,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    clamped_limit = max(1, min(limit, 20))

    content_ver = await cache_service.get_version("content", user_id)
    cache_key = cache_service.namespaced(
        "content",
        "continue",
        "u",
        user_id,
        "ver",
        str(content_ver),
        "lim",
        str(clamped_limit),
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    try:
        await db.execute(select(ContentProgressCursor.id).limit(1))
    except ProgrammingError as exc:
        if _is_missing_cursor_table_error(exc):
            return {"items": []}
        raise

    items = await build_continue_items(db=db, user_id=user_id)
    ordered_items = sort_continue_items(items)
    response = {"items": ordered_items[:clamped_limit]}
    await cache_service.set(cache_key, response, ttl_seconds=30)
    return response
