from __future__ import annotations

from typing import Any

from app.models.content.source_subscription_schemas import CoverResource


LOCAL_BOOK_ASSET_SOURCE_TYPE = "local-book"
COVER_THUMB_ASSET_PATH = "cover-thumb"


def build_shelf_cover_resource(item: Any, *, include_cover: bool) -> CoverResource | None:
    if not include_cover:
        return None

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    cover_meta = detail.get("cover") if isinstance(detail.get("cover"), dict) else {}
    version = _clean_optional_string(cover_meta.get("version"))
    image_url = _clean_optional_string(getattr(item, "cover_url", None))
    thumbnail_url = _build_local_book_thumbnail_url(
        item_id=getattr(item, "item_id", None),
        detail=detail,
        cover_meta=cover_meta,
        version=version,
    )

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
    return _clean_optional_string(getattr(item, "cover_url", None))


def _build_local_book_thumbnail_url(
    *,
    item_id: Any,
    detail: dict[str, Any],
    cover_meta: dict[str, Any],
    version: str | None,
) -> str | None:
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


def _clean_optional_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed or None
