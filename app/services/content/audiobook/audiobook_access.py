"""SQL admission for indexed audiobooks; file names and progress are not grants."""

from dataclasses import dataclass
from typing import Any, Mapping
from urllib.parse import quote

from sqlalchemy import and_, false, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.audiobook_orm import AudiobookFeed, AudiobookSubscription
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
)
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.core.library_entries import active_library_entry_clause
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.audiobook_transcript_projection import (
    managed_transcript_statuses,
)


BUILTIN_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:local"
RSS_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:rss"


def indexed_audiobook_access_clause(user_id: str | None):
    """Keep private imported membership distinct from RSS subscription authority.

    Callers join SourceItem/ContentSource and check their readiness separately.
    A device-only progress cursor is not permission to read a same-ID server book.
    """
    if not isinstance(user_id, str) or not user_id.strip():
        return false()
    subscribed = (
        select(AudiobookFeed.id)
        .join(AudiobookSubscription, AudiobookSubscription.feed_id == AudiobookFeed.id)
        .where(
            AudiobookFeed.source_item_id == SourceItem.id,
            AudiobookFeed.status == "active",
            AudiobookSubscription.user_id == user_id,
        )
        .correlate_except(AudiobookFeed, AudiobookSubscription)
        .exists()
    )
    return and_(
        ContentSource.source_type == "audiobook",
        or_(
            and_(
                ContentSource.source_id == BUILTIN_AUDIOBOOK_SOURCE_ID,
                SourceItem.item_type == "audiobook_book",
                active_library_entry_clause(user_id),
            ),
            and_(
                ContentSource.source_id == RSS_AUDIOBOOK_SOURCE_ID,
                SourceItem.item_type == "audiobook",
                subscribed,
            ),
        ),
    )


def _local_books(user_id: str | None):
    ready_upload = (
        select(ContentUploadAsset.id)
        .where(
            ContentUploadAsset.source_item_id == SourceItem.id,
            ContentUploadAsset.content_kind == "audiobook",
            ContentUploadAsset.status == "ready",
        )
        .correlate_except(ContentUploadAsset)
        .exists()
    )
    return (
        select(SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            ContentSource.source_id == BUILTIN_AUDIOBOOK_SOURCE_ID,
            ContentSource.source_type == "audiobook",
            ContentSource.status == "active",
            SourceItem.item_type == "audiobook_book",
            SourceItem.status == "active",
            active_library_entry_clause(user_id),
            or_(
                func.coalesce(SourceItem.detail_json["ingest_origin"].as_string(), "")
                != "user_upload",
                ready_upload,
            ),
        )
    )


_CATALOG_FIELDS = (
    "canonical_id",
    "author",
    "narrator",
    "publisher",
    "language",
    "description",
    "track_count",
    "transcript_status",
    "has_subtitles",
    "track_statuses",
    "ingest_origin",
)
_TRACK_FIELDS = ("track_id", "display_order", "has_subtitles", "start_time", "end_time")


def _json_field(column, key: str):
    # Native -> preserves JSON types on both supported dialects. Testing SQL NULL
    # also distinguishes an absent key from an explicitly retained JSON null.
    return column.op("->")(key)


@dataclass(frozen=True, slots=True)
class _CatalogMetadata:
    id: int
    item_id: str
    title: str
    cover_url: str | None
    cover_revision: str | None
    detail: dict[str, Any]


def _catalog_columns():
    cover_revision = (
        select(ContentPublication.revision)
        .where(
            ContentPublication.source_item_id == SourceItem.id,
            ContentPublication.kind == "audiobook",
            ContentPublication.state == "active",
            select(ContentPublicationResource.publication_id)
            .where(
                ContentPublicationResource.publication_id == ContentPublication.id,
                ContentPublicationResource.role == "cover",
            )
            .exists(),
        )
        .correlate(SourceItem)
        .scalar_subquery()
    )
    return (
        SourceItem.id,
        SourceItem.item_id,
        SourceItem.title,
        SourceItem.cover_url,
        cover_revision.label("cover_revision"),
        *(
            _json_field(SourceItem.detail_json, key).label(key)
            for key in _CATALOG_FIELDS
        ),
        _json_field(SourceItem.detail_json, "has_subtitles")
        .is_not(None)
        .label("has_subtitles_present"),
    )


def _catalog_metadata(row: Mapping) -> _CatalogMetadata:
    detail = {key: row[key] for key in _CATALOG_FIELDS}
    if not row["has_subtitles_present"]:
        detail.pop("has_subtitles")
    return _CatalogMetadata(
        id=row["id"],
        item_id=row["item_id"],
        title=row["title"],
        cover_url=row["cover_url"],
        cover_revision=row["cover_revision"],
        detail=detail,
    )


def _catalog_item(
    item: _CatalogMetadata, transcript_statuses: dict | None = None
) -> dict:
    """Allowlisted public index projection; never expose paths/uploader metadata."""
    detail = item.detail
    status = str(detail.get("transcript_status") or "none")
    has_subtitles = bool(
        detail.get("has_subtitles", status in {"completed", "has_original"})
    )
    if transcript_statuses is not None:
        states = transcript_statuses.values()
        status = (
            "completed"
            if "completed" in states
            else "has_original"
            if "has_original" in states
            else "none"
        )
        has_subtitles = status != "none"
    cover_url = item.cover_url
    if item.cover_revision:
        book_id = quote(item.item_id, safe="")
        version = quote(item.cover_revision, safe="")
        cover_url = f"/api/content/audiobook/{book_id}/cover?v={version}"
    return {
        "id": item.item_id,
        "title": item.title,
        "canonical_id": detail.get("canonical_id"),
        "author": detail.get("author"),
        "narrator": detail.get("narrator"),
        "publisher": detail.get("publisher"),
        "language": detail.get("language"),
        "description": detail.get("description"),
        "track_count": max(0, int(detail.get("track_count") or 0)),
        "has_subtitles": has_subtitles,
        "transcript_status": status,
        "track_statuses": (
            transcript_statuses
            if transcript_statuses is not None
            else dict(detail.get("track_statuses") or {})
        ),
        "cover_image_url": cover_url,
        "managed": detail.get("ingest_origin") == "user_upload",
    }


async def list_local_audiobooks(
    db: AsyncSession, *, user_id: str | None, limit: int | None = None, offset: int = 0
) -> tuple[list[dict], int]:
    statement = _local_books(user_id)
    total = int(
        await db.scalar(select(func.count()).select_from(statement.subquery())) or 0
    )
    statement = statement.order_by(SourceItem.title, SourceItem.item_id).offset(
        max(0, offset)
    )
    if limit is not None:
        statement = statement.limit(max(0, limit))
    rows = await db.execute(statement.with_only_columns(*_catalog_columns()))
    items = [_catalog_metadata(row) for row in rows.mappings()]
    statuses = await managed_transcript_statuses(
        db, user_id=user_id, item_ids=[item.id for item in items]
    )
    return [_catalog_item(item, statuses.get(item.id)) for item in items], total


async def get_local_audiobook(
    db: AsyncSession, *, user_id: str | None, book_id: str
) -> dict | None:
    result = await db.execute(
        _local_books(user_id)
        .with_only_columns(*_catalog_columns())
        .where(SourceItem.item_id == book_id)
    )
    row = result.mappings().one_or_none()
    if row is None:
        return None
    item = _catalog_metadata(row)
    statuses = await managed_transcript_statuses(
        db, user_id=user_id, item_ids=[item.id]
    )
    return _catalog_item(item, statuses.get(item.id))


async def require_local_audiobook_access(
    db: AsyncSession,
    *,
    user_id: str | None,
    book_id: str,
    track_index: int | None = None,
) -> int:
    """DB-only admission before any provider or file work, for operator/import alike."""
    statement = (
        _local_books(user_id)
        .with_only_columns(SourceItem.id)
        .where(SourceItem.item_id == book_id)
    )
    if track_index is not None:
        statement = statement.where(
            select(SourceItemUnit.id)
            .where(
                SourceItemUnit.source_item_id == SourceItem.id,
                SourceItemUnit.source_type == "audiobook",
                SourceItemUnit.unit_index == track_index,
                SourceItemUnit.status == "active",
            )
            .correlate_except(SourceItemUnit)
            .exists()
        )
    item_id = await db.scalar(statement)
    if item_id is None:
        raise FileNotFoundError("Audiobook not found")
    return item_id


async def lock_local_audiobook_publication(
    db: AsyncSession, *, user_id: str, book_id: str, track_index: int
) -> int:
    """Serialize final derived publication against entry withdrawal, item first.

    The caller starts SQLite's writer before its first read. Do not carry this
    transaction across ASR, staging or provider work. Recheck all admission
    predicates in a fresh statement after a PostgreSQL lock wait.
    """
    item_id = await db.scalar(
        _local_books(user_id)
        .with_only_columns(SourceItem.id)
        .where(SourceItem.item_id == book_id)
        .with_for_update(of=SourceItem)
    )
    if item_id is None:
        raise FileNotFoundError("Audiobook not found")
    current_id = await require_local_audiobook_access(
        db, user_id=user_id, book_id=book_id, track_index=track_index
    )
    if current_id != item_id:
        raise FileNotFoundError("Audiobook not found")
    return item_id


async def get_local_audiobook_tracks(
    db: AsyncSession,
    *,
    user_id: str | None,
    book_id: str,
    include_transcription_status: bool = False,
) -> list[dict]:
    item_id = await require_local_audiobook_access(db, user_id=user_id, book_id=book_id)
    units = await db.execute(
        select(
            SourceItemUnit.unit_index,
            SourceItemUnit.title,
            *(
                _json_field(SourceItemUnit.detail_json, key).label(key)
                for key in _TRACK_FIELDS
            ),
            _json_field(SourceItemUnit.detail_json, "display_order")
            .is_not(None)
            .label("display_order_present"),
        )
        .where(
            SourceItemUnit.source_item_id == item_id,
            SourceItemUnit.source_type == "audiobook",
            SourceItemUnit.status == "active",
        )
        .order_by(SourceItemUnit.unit_index)
    )
    statuses = await managed_transcript_statuses(
        db,
        user_id=user_id,
        item_ids=[item_id],
        include_jobs=include_transcription_status,
    )
    managed = statuses.get(item_id)
    tracks = []
    for unit in units.mappings():
        unit_index = unit["unit_index"]
        tracks.append(
            {
                "index": unit_index,
                "track_id": unit["track_id"]
                or build_local_audiobook_track_id(book_id, unit_index),
                "display_order": (
                    unit["display_order"]
                    if unit["display_order_present"]
                    else unit_index
                ),
                "title": unit["title"],
                "has_subtitles": (
                    managed.get(unit_index, "none") in {"completed", "has_original"}
                    if managed is not None
                    else bool(unit["has_subtitles"])
                ),
                "start_time": unit["start_time"] or 0,
                "end_time": unit["end_time"],
            }
        )
        if include_transcription_status and managed is not None:
            tracks[-1]["transcript_status"] = managed.get(unit_index, "none")
    return tracks
