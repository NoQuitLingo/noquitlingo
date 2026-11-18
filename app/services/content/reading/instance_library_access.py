from __future__ import annotations

from typing import Any

from sqlalchemy import inspect
from sqlalchemy.orm.attributes import NO_VALUE

from app.models.content.content_orm import SourceItem


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
PLAIN_TEXT_SOURCE_FORMAT = "plain_text"


def _clean_string(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned or None


def source_item_detail(item: Any) -> dict[str, Any]:
    """Read present metadata without triggering a deferred content load.

    Already-loaded/assigned detail is authoritative, even None: the generated
    catalog can still describe the preceding write until flush. An unloaded ORM
    payload uses only an already-present stored catalog. Summaries and finite
    policy adapters have explicit metadata of their own.
    """
    if isinstance(item, SourceItem):
        state = inspect(item)
        detail = state.attrs.detail_json.loaded_value
        if detail is NO_VALUE:
            detail = state.attrs.catalog_metadata_json.loaded_value
    else:
        detail = getattr(item, "detail_json", NO_VALUE)
        if detail is NO_VALUE:
            detail = getattr(item, "catalog_metadata", None)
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


# Classification is not authorization. Runtime queries must use the SQL
# membership/plain-text predicate in content.core.library_entries.
