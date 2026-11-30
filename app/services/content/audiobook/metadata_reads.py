"""Finite RSS audiobook metadata, separate from authoritative content payloads."""

from collections.abc import Mapping
from dataclasses import dataclass, fields
from typing import Any

from app.models.content.audiobook_orm import AudiobookFeed
from app.models.content.content_orm import SourceItem, SourceItemUnit


def rss_detail_value(column, key: str):
    # Native JSON -> preserves JSON scalar types on SQLite and PostgreSQL. In
    # SQL, missing is NULL while an explicit JSON null remains a present value.
    return column.op("->")(key)


def rss_cover_path(book_id: str, publisher_cover_url: object) -> str | None:
    if not isinstance(publisher_cover_url, str) or not publisher_cover_url:
        return None
    return f"/api/content/audiobook/books/{book_id}/cover"


@dataclass(frozen=True, slots=True)
class RssBookMetadata:
    id: int
    book_id: str
    title: str
    summary: str | None
    feed_id: int
    author: str | None
    publisher: str | None
    language: str | None
    cover_url: str | None
    track_count: int | None
    provenance_label: str | None


def rss_book_columns() -> tuple[Any, ...]:
    return (
        SourceItem.id,
        SourceItem.item_id.label("book_id"),
        SourceItem.title,
        SourceItem.summary,
        AudiobookFeed.id.label("feed_id"),
        *(
            rss_detail_value(SourceItem.detail_json, name).label(name)
            for name in (
                "author",
                "publisher",
                "language",
                "cover_url",
                "track_count",
                "provenance_label",
            )
        ),
    )


def rss_book_from_row(row: Mapping[str, Any]) -> RssBookMetadata:
    return RssBookMetadata(
        **{field.name: row[field.name] for field in fields(RssBookMetadata)}
    )


@dataclass(frozen=True, slots=True)
class RssChapterMetadata:
    id: int
    source_item_id: int
    unit_index: int
    title: str
    status: str
    track_id: str | None
    display_order: int | None
    duration_seconds: int | None
    file_size_bytes: int | None
    mime_type: str | None
    media_revision: str | None


def rss_chapter_columns() -> tuple[Any, ...]:
    display_order = rss_detail_value(SourceItemUnit.detail_json, "display_order")
    return (
        SourceItemUnit.id,
        SourceItemUnit.source_item_id,
        SourceItemUnit.unit_index,
        SourceItemUnit.title,
        SourceItemUnit.status,
        *(
            rss_detail_value(SourceItemUnit.detail_json, name).label(name)
            for name in (
                "track_id",
                "display_order",
                "duration_seconds",
                "file_size_bytes",
                "mime_type",
                "media_revision",
            )
        ),
        display_order.is_not(None).label("display_order_present"),
    )


def rss_chapter_from_row(row: Mapping[str, Any]) -> RssChapterMetadata:
    values = {field.name: row[field.name] for field in fields(RssChapterMetadata)}
    # dict.get(key, index) defaults only for a missing key, not explicit null.
    if not row["display_order_present"]:
        values["display_order"] = row["unit_index"]
    return RssChapterMetadata(**values)
