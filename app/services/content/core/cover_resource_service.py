from __future__ import annotations

from typing import Any

from fastapi.concurrency import run_in_threadpool

from app.models.content.source_subscription_schemas import CoverResource
from app.services.content.comic.comic_cover_service import build_comic_cover_thumbnail_url
from app.services.content.reading.remote_reading_cover_cache_service import (
    build_remote_reading_cover_asset_url,
    generate_remote_reading_cover_metadata,
    is_remote_reading_data_image_uri,
    is_remote_reading_cover_metadata,
)


LOCAL_BOOK_ASSET_SOURCE_TYPE = "local-book"
COVER_THUMB_ASSET_PATH = "cover-thumb"
COVER_LARGE_ASSET_PATH = "cover-large"


def build_shelf_cover_resource(item: Any, *, include_cover: bool) -> CoverResource | None:
    if not include_cover:
        return None

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    cover_meta = detail.get("cover") if isinstance(detail.get("cover"), dict) else {}
    version = _clean_optional_string(cover_meta.get("version"))
    image_url = _clean_optional_string(getattr(item, "cover_url", None))
    thumbnail_url = _build_remote_reading_thumbnail_url(cover_meta, version)
    if thumbnail_url is None:
        thumbnail_url = _build_podcast_thumbnail_url(item, detail)
    if thumbnail_url is None:
        thumbnail_url = _build_comic_thumbnail_url(
            item_id=getattr(item, "item_id", None),
            item_type=getattr(item, "item_type", None),
            cover_meta=cover_meta,
            version=version,
        )
    if thumbnail_url is None:
        thumbnail_url = _build_local_book_thumbnail_url(
            item_id=getattr(item, "item_id", None),
            item_type=getattr(item, "item_type", None),
            detail=detail,
            cover_meta=cover_meta,
            version=version,
        )
    large_url = _build_local_book_large_url(
        item_id=getattr(item, "item_id", None),
        item_type=getattr(item, "item_type", None),
        detail=detail,
        cover_meta=cover_meta,
        version=version,
    )
    if large_url is not None:
        image_url = large_url

    if is_remote_reading_cover_metadata(cover_meta) and thumbnail_url is not None:
        image_url = None

    if thumbnail_url is None and image_url is None and version is None:
        return None

    return CoverResource(
        thumbnail_url=thumbnail_url,
        image_url=image_url,
        version=version,
    )


def build_list_cover_url(item: Any) -> str | None:
    cover = build_shelf_cover_resource(item, include_cover=True)
    if cover and _clean_optional_string(cover.thumbnail_url):
        return cover.thumbnail_url
    return build_payload_cover_url(item)


def build_payload_cover_url(item: Any) -> str | None:
    cover_url = _clean_optional_string(getattr(item, "cover_url", None))
    if cover_url and is_remote_reading_data_image_uri(cover_url):
        return None
    return cover_url


async def ensure_shelf_cover_resource(item: Any) -> tuple[CoverResource | None, bool]:
    cover = build_shelf_cover_resource(item, include_cover=True)
    if cover and _clean_optional_string(cover.thumbnail_url):
        return cover, False

    cover_url = _clean_optional_string(getattr(item, "cover_url", None))
    if cover_url is None or not is_remote_reading_data_image_uri(cover_url):
        return cover, False

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    existing_cover = detail.get("cover") if isinstance(detail.get("cover"), dict) else None
    cover_metadata = await run_in_threadpool(
        generate_remote_reading_cover_metadata,
        item_db_id=getattr(item, "id"),
        cover_url=cover_url,
        existing_metadata=existing_cover,
    )
    if not cover_metadata:
        return cover, False

    next_detail = dict(detail)
    next_detail["original_cover_url"] = cover_url
    next_detail["cover"] = cover_metadata
    item.detail_json = next_detail
    item.cover_url = None
    return build_shelf_cover_resource(item, include_cover=True), True


def build_shelf_cover_url(item: Any, *, include_cover: bool = True) -> str | None:
    if not include_cover:
        return None
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    cover_meta = detail.get("cover") if isinstance(detail.get("cover"), dict) else {}
    if is_remote_reading_cover_metadata(cover_meta):
        cover = build_shelf_cover_resource(item, include_cover=True)
        if cover and _clean_optional_string(cover.thumbnail_url):
            return None
    return build_payload_cover_url(item)


def _build_remote_reading_thumbnail_url(
    cover_meta: dict[str, Any],
    version: str | None,
) -> str | None:
    if not is_remote_reading_cover_metadata(cover_meta):
        return None
    cover_id = _clean_optional_string(cover_meta.get("cover_id"))
    if cover_id is None:
        return None
    return build_remote_reading_cover_asset_url(cover_id, version)


def _build_podcast_thumbnail_url(item: Any, detail: dict[str, Any]) -> str | None:
    if getattr(item, "item_type", None) != "podcast_episode":
        return None
    episode_id = detail.get("episode_id")
    if not isinstance(episode_id, int):
        return None
    return f"/api/podcast/episode/{episode_id}/artwork?variant=thumb"


def _build_local_book_thumbnail_url(
    *,
    item_id: Any,
    item_type: Any,
    detail: dict[str, Any],
    cover_meta: dict[str, Any],
    version: str | None,
) -> str | None:
    if item_type != "book":
        return None
    thumbnail_asset_key = _clean_optional_string(cover_meta.get("thumbnail_asset_key"))
    if thumbnail_asset_key is None:
        return None

    local_book_id = _clean_optional_string(detail.get("local_book_id"))
    if local_book_id is None:
        local_book_id = _clean_optional_string(item_id)
    if local_book_id is None:
        return None

    suffix = f"&v={version}" if version else ""
    return (
        f"/api/content/asset?source_id={LOCAL_BOOK_ASSET_SOURCE_TYPE}:{local_book_id}:0"
        f"&path={COVER_THUMB_ASSET_PATH}{suffix}"
    )


def _build_local_book_large_url(
    *,
    item_id: Any,
    item_type: Any,
    detail: dict[str, Any],
    cover_meta: dict[str, Any],
    version: str | None,
) -> str | None:
    if item_type != "book":
        return None
    has_cached_cover = _clean_optional_string(
        cover_meta.get("large_asset_key")
    ) or _clean_optional_string(cover_meta.get("thumbnail_asset_key"))
    if has_cached_cover is None:
        return None

    local_book_id = _clean_optional_string(detail.get("local_book_id"))
    if local_book_id is None:
        local_book_id = _clean_optional_string(item_id)
    if local_book_id is None:
        return None

    suffix = f"&v={version}" if version else ""
    return (
        f"/api/content/asset?source_id={LOCAL_BOOK_ASSET_SOURCE_TYPE}:{local_book_id}:0"
        f"&path={COVER_LARGE_ASSET_PATH}{suffix}"
    )


def _build_comic_thumbnail_url(
    *,
    item_id: Any,
    item_type: Any,
    cover_meta: dict[str, Any],
    version: str | None,
) -> str | None:
    if item_type != "comic_book":
        return None
    thumbnail_asset_key = _clean_optional_string(cover_meta.get("thumbnail_asset_key"))
    comic_id = _clean_optional_string(item_id)
    if thumbnail_asset_key is None or comic_id is None:
        return None
    return build_comic_cover_thumbnail_url(comic_id, version)


def _clean_optional_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed or None
