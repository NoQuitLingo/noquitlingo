from __future__ import annotations

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.capabilities import capabilities_for_session
from app.models.orm import ContentSource, SourceItem
from app.services.content.comic.comic_content_indexer import (
    BUILTIN_VISUAL_READING_SOURCE_ID,
)
from app.services.content.core.library_entries import active_library_entry_clause
from app.services.content_providers.comic.revision import ComicDocumentRevisionChanged


def _indexed_filename_from_detail(detail: object) -> str | None:
    if not isinstance(detail, dict):
        return None
    index_status = detail.get("index_status")
    if index_status in {"unreadable", "failed"}:
        return None
    filename = detail.get("filename")
    if isinstance(filename, str) and filename.strip():
        return filename.strip()
    return None


def _admitted_comic(item_id: str, user_id: str):
    return (
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID,
            ContentSource.source_type == "visual-reading",
            ContentSource.status == "active",
            SourceItem.item_id == item_id,
            SourceItem.item_type == "comic_book",
            SourceItem.status == "active",
            active_library_entry_clause(user_id),
        )
        .limit(1)
    )


async def resolve_indexed_comic_filename(
    db: AsyncSession,
    *,
    item_id: str,
    user_id: str,
) -> str | None:
    """DB-only admission snapshot; the caller closes its session before file work.

    Do not scan or resolve provider paths here. An unknown/unadmitted reference
    must not inspect server files; the provider validates an admitted path later.
    """
    detail = await db.scalar(
        _admitted_comic(item_id, user_id).with_only_columns(
            SourceItem.catalog_metadata_json
        )
    )
    return _indexed_filename_from_detail(detail)


async def resolve_managed_comic_item_id(
    db: AsyncSession, *, item_id: str, user_id: str
) -> int | None:
    """Select managed serving without consulting an archive or granting access."""
    return await db.scalar(
        _admitted_comic(item_id, user_id)
        .with_only_columns(SourceItem.id)
        .where(
            SourceItem.catalog_metadata_json["storage_mode"].as_string() == "managed"
        )
    )


async def lock_indexed_comic_publication(
    db: AsyncSession,
    *,
    item_id: str,
    user_id: str,
    filename: str,
    document_revision: str,
) -> None:
    """Short final DB phase; caller already verified image and current source bytes."""
    statement = _admitted_comic(item_id, user_id)
    if capabilities_for_session(db).dialect == "sqlite":
        # SQLite ignores FOR UPDATE. Acquire its writer before the final read;
        # preserve the semantic timestamp and never hold this across file work.
        await db.execute(
            update(SourceItem)
            .where(SourceItem.id.in_(statement.with_only_columns(SourceItem.id)))
            .values(updated_at=SourceItem.updated_at)
            .execution_options(synchronize_session=False)
        )
    item = await db.scalar(
        statement.with_for_update().execution_options(populate_existing=True)
    )
    if (
        item is None
        or _indexed_filename_from_detail(item.catalog_metadata_json) != filename
    ):
        raise FileNotFoundError("Comic not found or not accessible")
    # PostgreSQL may have waited behind withdrawal with an older statement
    # snapshot. Both owners lock SourceItem first; recheck membership under it.
    if not await db.scalar(
        select(active_library_entry_clause(user_id, item_id=item.id))
    ):
        raise FileNotFoundError("Comic not found or not accessible")
    indexed_revision = item.catalog_metadata_json.get("document_revision")
    if indexed_revision is not None and indexed_revision != document_revision:
        raise ComicDocumentRevisionChanged(indexed_revision)


async def get_indexed_comic_cover_thumbnail_metadata(
    db: AsyncSession,
    *,
    item_id: str,
    user_id: str,
) -> dict | None:
    """Project only an admitted cover; release the session before cache/file I/O."""
    cover = await db.scalar(
        _admitted_comic(item_id, user_id).with_only_columns(
            SourceItem.catalog_metadata_json["cover"]
        )
    )
    return dict(cover) if isinstance(cover, dict) else None
