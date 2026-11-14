from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

from app.models.content.source_subscription_schemas import CoverResource
from app.services.content.comic.comic_cover_service import (
    build_comic_cover_thumbnail_url,
)
from app.services.content.reading.instance_library_access import source_item_detail


LOCAL_BOOK_ASSET_SOURCE_TYPE = "local-book"
COVER_THUMB_ASSET_PATH = "cover-thumb"
COVER_LARGE_ASSET_PATH = "cover-large"


def build_local_book_cover_asset_url(item_id: str, path="cover", version=None):
    suffix = f"&v={quote(version, safe='')}" if version else ""
    return (
        f"/api/content/asset?source_id={LOCAL_BOOK_ASSET_SOURCE_TYPE}:"
        f"{quote(item_id, safe='')}:0&path={path}{suffix}"
    )


def build_shelf_cover_resource(
    item: Any, *, include_cover: bool
) -> CoverResource | None:
    if not include_cover:
        return None

    detail = source_item_detail(item)
    cover_meta = detail.get("cover") if isinstance(detail.get("cover"), dict) else {}
    version = _clean_optional_string(cover_meta.get("version"))
    image_url = _clean_cover_url(getattr(item, "cover_url", None))
    item_type = getattr(item, "item_type", None)
    if item_type in {"book", "comic_book"} and detail.get("storage_mode") == "managed":
        # Use the indexed content revision, not the derivative's short version.
        # Fresh admission and strong validators bind the actual publication/bytes.
        version = _clean_optional_string(
            detail.get("document_revision")
            if item_type == "comic_book"
            else getattr(item, "checksum", None)
            if detail.get("source_format") == "pdf"
            else getattr(item, "active_epub_artifact_key", None)
        )
        if item_type == "comic_book" and (
            version is None or not re.fullmatch(r"sha256:[0-9a-f]{64}", version)
        ):
            return CoverResource(image_url=image_url) if image_url else None
        thumbnail_url = _build_managed_cover_url(
            getattr(item, "id", None),
            cover_meta,
            "thumbnail_asset_key",
            COVER_THUMB_ASSET_PATH,
            version,
        )
        large_url = _build_managed_cover_url(
            getattr(item, "id", None),
            cover_meta,
            "large_asset_key",
            COVER_LARGE_ASSET_PATH,
            version,
        )
        if thumbnail_url is None and large_url is None:
            version = None
    else:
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
    return _clean_cover_url(getattr(item, "cover_url", None))


async def ensure_shelf_cover_resource(item: Any) -> tuple[CoverResource | None, bool]:
    return build_shelf_cover_resource(item, include_cover=True), False


def build_shelf_cover_url(item: Any, *, include_cover: bool = True) -> str | None:
    if not include_cover:
        return None
    return build_payload_cover_url(item)


def _build_managed_cover_url(
    item_id: Any,
    cover_meta: dict[str, Any],
    asset_key: str,
    variant: str,
    version: str | None,
) -> str | None:
    if (
        type(item_id) is not int
        or not 0 < item_id <= 2**31 - 1
        or _clean_optional_string(cover_meta.get(asset_key)) is None
    ):
        return None
    suffix = f"?v={quote(version, safe='')}" if version else ""
    return f"/api/content/delivery/cover/{item_id}/{variant}{suffix}"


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

    return build_local_book_cover_asset_url(
        local_book_id, COVER_THUMB_ASSET_PATH, version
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

    return build_local_book_cover_asset_url(
        local_book_id, COVER_LARGE_ASSET_PATH, version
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


def _clean_cover_url(value: Any) -> str | None:
    cleaned = _clean_optional_string(value)
    if cleaned is None or cleaned.lower().startswith("data:image"):
        return None
    return cleaned


def _clean_optional_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    return trimmed or None
