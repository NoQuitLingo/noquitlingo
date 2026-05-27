from __future__ import annotations

from typing import Any

from fastapi.concurrency import run_in_threadpool

from app.models.content.source_subscription_schemas import CoverResource
from app.models.orm import ContentSource, SourceItem
from app.services.content.core.cover_resource_service import (
    build_shelf_cover_resource,
    ensure_shelf_cover_resource,
)
from app.services.content.reading.remote_reading_cover_cache_service import (
    generate_remote_reading_cover_metadata,
    is_remote_reading_data_image_uri,
)
from app.services.content.subscription.source_subscription_discover import fetch_discover_json


def _source_items_url(source: ContentSource) -> str | None:
    detail = source.detail_json if isinstance(source.detail_json, dict) else {}
    items_url = detail.get("items_url")
    if isinstance(items_url, str) and items_url.strip():
        return items_url.strip()
    return None


def _find_remote_item_cover_url(payload: dict[str, Any], item_id: str) -> str | None:
    items = payload.get("items")
    if not isinstance(items, list):
        return None
    for entry in items:
        if not isinstance(entry, dict):
            continue
        if entry.get("item_id") != item_id:
            continue
        cover_url = entry.get("cover_url")
        if isinstance(cover_url, str) and is_remote_reading_data_image_uri(cover_url):
            return cover_url
        return None
    return None


async def ensure_remote_reading_cover_resource(
    item: SourceItem,
    source: ContentSource,
) -> tuple[CoverResource | None, bool]:
    cover, repaired = await ensure_shelf_cover_resource(item)
    if cover and cover.thumbnail_url:
        return cover, repaired

    if source.source_type != "reading":
        return cover, repaired

    items_url = _source_items_url(source)
    if items_url is None:
        return cover, repaired

    payload = await fetch_discover_json(items_url)
    cover_url = _find_remote_item_cover_url(payload, item.item_id)
    if cover_url is None:
        return cover, repaired

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    existing_cover = detail.get("cover") if isinstance(detail.get("cover"), dict) else None
    cover_metadata = await run_in_threadpool(
        generate_remote_reading_cover_metadata,
        item_db_id=item.id,
        cover_url=cover_url,
        existing_metadata=existing_cover,
    )
    if not cover_metadata:
        return cover, repaired

    next_detail = dict(detail)
    next_detail["original_cover_url"] = cover_url
    next_detail["cover"] = cover_metadata
    item.detail_json = next_detail
    item.cover_url = None
    return build_shelf_cover_resource(item, include_cover=True), True
