import hashlib
from typing import Literal, Optional

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.learning.vocabulary_schemas import (
    UnfamiliarItemsResponse,
)
from app.services.core.cache_service import cache_service
from app.services.learning import unfamiliar_items_pipeline

UNFAMILIAR_ITEMS_CACHE_TTL_SECONDS = 300


def _hash_token(value: Optional[str]) -> str:
    normalized = (value or "").strip().lower()
    if not normalized:
        return "_"
    return hashlib.sha1(normalized.encode("utf-8")).hexdigest()[:12]


async def fetch_unfamiliar_items(
    *,
    db: AsyncSession,
    user_id: str,
    limit: int = 100,
    offset: int = 0,
    item_type: Literal["all", "word", "phrase"] = "all",
    sort: Literal["recent", "count", "difficulty"] = "recent",
    q: Optional[str] = None,
) -> UnfamiliarItemsResponse:
    vocab_ver = await cache_service.get_version("vocab", user_id)
    key = cache_service.namespaced(
        "vocab",
        "unfamiliar",
        "u",
        user_id,
        "ver",
        str(vocab_ver),
        "item",
        item_type,
        "sort",
        sort,
        "q",
        _hash_token(q),
        "off",
        str(offset),
        "lim",
        str(limit),
    )
    cached = await cache_service.get(key)
    if cached is not None:
        return UnfamiliarItemsResponse.model_validate(cached)

    max_scan_rows = 3000
    items_map, mastered_items = await unfamiliar_items_pipeline.collect_from_sources(
        db=db,
        user_id=user_id,
        max_scan_rows=max_scan_rows,
    )
    unfamiliar_items = unfamiliar_items_pipeline.finalize_unfamiliar_items(
        items_map=items_map,
        mastered_items=mastered_items,
        item_type=item_type,
        q=q,
    )
    unfamiliar_items = unfamiliar_items_pipeline.sort_unfamiliar_items(
        unfamiliar_items,
        sort=sort,
    )

    total = len(unfamiliar_items)
    paged_items = unfamiliar_items[offset : offset + limit]

    response = UnfamiliarItemsResponse(
        items=paged_items,
        total=total,
        limit=limit,
        offset=offset,
    )
    await cache_service.set(
        key,
        response.model_dump(mode="json"),
        ttl_seconds=UNFAMILIAR_ITEMS_CACHE_TTL_SECONDS,
    )
    return response
