from __future__ import annotations

from typing import Any


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
PLAIN_TEXT_SOURCE_FORMAT = "plain_text"


def _clean_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned or None


def source_item_detail(item: Any) -> dict[str, Any]:
    detail = getattr(item, "detail_json", None)
    return detail if isinstance(detail, dict) else {}


def source_item_format(item: Any) -> str | None:
    value = _clean_string(source_item_detail(item).get("source_format"))
    return value.lower() if value else None


def is_managed_upload_reading_book(item: Any) -> bool:
    detail = source_item_detail(item)
    digest = _clean_string(detail.get("upload_asset_sha256"))
    return bool(
        detail.get("ingest_origin") == "user_upload"
        and digest
        and len(digest) == 64
        and all(character in "0123456789abcdef" for character in digest.lower())
    )


def is_instance_library_reading_book(source: Any, item: Any) -> bool:
    """Return whether a SourceItem is a scanner-managed instance Reading book."""

    if getattr(source, "source_id", None) != BUILTIN_READING_SOURCE_ID:
        return False
    if getattr(source, "source_type", None) != "reading":
        return False
    if getattr(item, "item_type", None) != "book":
        return False

    detail = source_item_detail(item)
    local_book_id = _clean_string(detail.get("local_book_id"))
    source_format = source_item_format(item)
    return bool(
        local_book_id and source_format and source_format != PLAIN_TEXT_SOURCE_FORMAT
    )


def user_can_access_reading_source_item(
    source: Any,
    item: Any,
    *,
    user_id: str,
) -> bool:
    """Apply the complete Reading file/plain-text access rule."""

    if is_instance_library_reading_book(source, item):
        return True

    if source_item_format(item) != PLAIN_TEXT_SOURCE_FORMAT:
        return False

    owner_user_id = _clean_string(source_item_detail(item).get("owner_user_id"))
    return owner_user_id == user_id
