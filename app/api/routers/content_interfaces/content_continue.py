from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionLocal, get_db
from app.services.content.core.continue_items_service import (
    build_continue_items,
    sort_continue_items,
)
from app.services.core.cache_service import cache_service
from app.services.core.swr_cache import swr_cache

router = APIRouter()
CONTINUE_CACHE_FRESH_SECONDS = 30
CONTINUE_CACHE_STALE_SECONDS = 15 * 60


async def _build_continue_response_in_new_session(
    *,
    user_id: str,
    limit: int,
) -> dict:
    async with AsyncSessionLocal() as db:
        items = await build_continue_items(db=db, user_id=user_id)
    ordered_items = sort_continue_items(items)
    return {"items": ordered_items[:limit]}


async def _build_continue_response(
    db: AsyncSession,
    *,
    user_id: str,
    limit: int,
) -> dict:
    items = await build_continue_items(db=db, user_id=user_id)
    ordered_items = sort_continue_items(items)
    return {"items": ordered_items[:limit]}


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
    cached, state = await swr_cache.get(cache_key)
    if state == "fresh":
        return cached
    if state == "stale":
        await swr_cache.refresh_in_background(
            cache_key,
            lambda: _build_continue_response_in_new_session(
                user_id=user_id,
                limit=clamped_limit,
            ),
            fresh_seconds=CONTINUE_CACHE_FRESH_SECONDS,
            stale_seconds=CONTINUE_CACHE_STALE_SECONDS,
        )
        return cached

    response = await _build_continue_response(
        db,
        user_id=user_id,
        limit=clamped_limit,
    )
    await swr_cache.set(
        cache_key,
        response,
        fresh_seconds=CONTINUE_CACHE_FRESH_SECONDS,
        stale_seconds=CONTINUE_CACHE_STALE_SECONDS,
    )
    return response
