from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import case, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.db import AsyncSessionFactory, open_async_session
from app.db.upsert import with_for_update_if_supported
from app.core.datetime_utils import (
    normalize_instant_for_ordering,
    parse_datetime_string,
    utc_now,
)
from app.models.content.source_subscription_schemas import (
    DiscoverSourceType,
    LearningMode,
    ModeCapabilityState,
    OpenItemResponse,
)
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.resource_paths import content_paths
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_item_content_options,
)
from app.services.content.core.source_item_reads import (
    SourceItemSummary,
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.content.reading.book_conversion_service import (
    LOCAL_BOOK_MATERIALIZATION_VERSION,
    BookConversionError,
    ensure_local_book_epub,
)
from app.services.content.reading.local_book_cover_service import (
    LocalBookCoverResult,
    prepare_local_book_cover,
)
from app.services.content.reading.local_book_library import (
    LocalBookFormat,
    LocalBookRecord,
)
from app.services.content.reading.instance_library_access import (
    is_instance_library_reading_book,
    source_item_detail,
    source_item_format,
)
from app.services.content.core.library_entries import (
    accessible_indexed_item_clause,
    active_library_entry_clause,
)
from app.services.content_providers.epub.artifact import current_epub_schema_identity
from app.services.content import source_item_refresh as refresh_ops
from app.services.core.cache_service import cache_service
from app.services.core.observability import ApplicationError


logger = logging.getLogger(__name__)


PODCAST_SOURCE_PREFIX = "podcast:rss:"
BUILTIN_SOURCE_PREFIX = "builtin:"
BUILTIN_LOCAL_PROVIDER = "builtin_local"
BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
BUILTIN_VISUAL_READING_SOURCE_ID = "builtin:visual-reading:local"
BUILTIN_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:local"
_DATE_TOKEN_PATTERN = re.compile(r"(20\d{2})[-./](\d{1,2})[-./](\d{1,2})")
READING_INDEX_BLOCKING_STATUSES = {
    "discovered",
    "queued",
    "indexing",
    "failed",
}


def _builtin_source_definitions() -> List[Dict[str, Any]]:
    return [
        {
            "source_id": BUILTIN_READING_SOURCE_ID,
            "source_type": DiscoverSourceType.READING,
            "title": "Local Reading Library",
            "summary": "Auto-managed local EPUB and PDF resources.",
        },
        {
            "source_id": BUILTIN_VISUAL_READING_SOURCE_ID,
            "source_type": DiscoverSourceType.VISUAL_READING,
            "title": "Local Comic Library",
            "summary": "Auto-managed local comics and image-page EPUB resources.",
        },
        {
            "source_id": BUILTIN_AUDIOBOOK_SOURCE_ID,
            "source_type": DiscoverSourceType.AUDIOBOOK,
            "title": "Audiobook Library",
            "summary": "Auto-managed audiobook resources.",
        },
    ]


def _is_builtin_source_id(source_id: str) -> bool:
    return source_id.startswith(BUILTIN_SOURCE_PREFIX)


def _is_builtin_local_source(source: ContentSource) -> bool:
    if not _is_builtin_source_id(source.source_id):
        return False
    detail = source.detail_json if isinstance(source.detail_json, dict) else {}
    return detail.get("provider") == BUILTIN_LOCAL_PROVIDER


def _builtin_source_definition_by_id(source_id: str) -> Optional[Dict[str, Any]]:
    for entry in _builtin_source_definitions():
        if entry["source_id"] == source_id:
            return entry
    return None


async def _ensure_builtin_local_source(
    db: AsyncSession,
    entry: Dict[str, Any],
) -> ContentSource:
    source_id = entry["source_id"]
    source_type: DiscoverSourceType = entry["source_type"]
    supports = _supports_for_source_type(source_type)
    detail_json = {
        "provider": BUILTIN_LOCAL_PROVIDER,
        "supports": [mode.value for mode in supports],
        "auto_managed": True,
        "allow_unsubscribe": False,
    }

    source_stmt = select(ContentSource).where(ContentSource.source_id == source_id)
    source_result = await db.execute(source_stmt)
    source = source_result.scalar_one_or_none()
    if source is None:
        source = ContentSource(
            source_id=source_id,
            source_type=source_type.value,
            title=entry["title"],
            cover_url=None,
            summary=entry["summary"],
            detail_json=detail_json,
            status="active",
        )
        db.add(source)
        await db.flush()
        return source

    source.source_type = source_type.value
    source.title = entry["title"]
    source.summary = entry["summary"]
    source.detail_json = detail_json
    source.status = "active"
    await db.flush()
    return source


def _decode_rss_url(encoded: str) -> str:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(f"{encoded}{padding}".encode("ascii")).decode(
        "utf-8"
    )


def parse_podcast_source_id(source_id: str) -> str:
    if not source_id.startswith(PODCAST_SOURCE_PREFIX):
        raise ValueError("Unsupported source_id")
    encoded = source_id[len(PODCAST_SOURCE_PREFIX) :]
    if not encoded:
        raise ValueError("Invalid source_id")
    return _decode_rss_url(encoded)


def _supports_for_source_type(source_type: DiscoverSourceType) -> List[LearningMode]:
    if source_type == DiscoverSourceType.PODCAST:
        return [LearningMode.PODCAST_NORMAL, LearningMode.PODCAST_INTENSIVE]
    if source_type == DiscoverSourceType.READING:
        return [LearningMode.READING, LearningMode.SENTENCE_STUDY]
    if source_type == DiscoverSourceType.AUDIOBOOK:
        return [LearningMode.AUDIOBOOK_CASUAL, LearningMode.AUDIOBOOK_TIMELINE]
    return []


async def refresh_builtin_local_source_items(
    db: AsyncSession,
    source_id: str,
    *,
    commit: bool = True,
) -> int:
    entry = _builtin_source_definition_by_id(source_id)
    if entry is None:
        raise ValueError("Unsupported built-in source")

    prepared_reading_items = None
    if entry["source_type"] == DiscoverSourceType.READING:
        # The caller may already have used this session for a short bookkeeping
        # phase. Commit it before directory scanning, metadata extraction, and
        # SHA-256 hashing so pooled connections never cross file work.
        await db.commit()
        existing_cover_metadata: dict[str, dict[str, Any]] = {}
        existing_source = (
            await db.execute(
                select(ContentSource).where(ContentSource.source_id == source_id)
            )
        ).scalar_one_or_none()
        if existing_source is not None:
            existing_rows = (
                await db.execute(
                    select(
                        SourceItem.item_id,
                        SourceItem.catalog_metadata_json["cover"].label("cover"),
                    ).where(SourceItem.source_db_id == existing_source.id)
                )
            ).all()
            existing_cover_metadata = {
                item_id: dict(cover)
                for item_id, cover in existing_rows
                if isinstance(cover, dict)
            }
        await db.commit()
        prepared_reading_items = await run_in_threadpool(
            refresh_ops.collect_reading_source_items_for_refresh,
            existing_cover_metadata,
        )

    source = await _ensure_builtin_local_source(db, entry)
    changed = await _refresh_source_items_for_source(
        db,
        source,
        prepared_reading_items=prepared_reading_items,
    )
    if commit:
        await db.commit()
    else:
        await db.flush()
    return changed


async def _refresh_source_items_for_source(
    db: AsyncSession,
    source: ContentSource,
    *,
    prepared_reading_items: list[dict[str, Any]] | None = None,
) -> int:
    # Refresh merges authoritative metadata/resources, unlike a shelf read.
    item_stmt = (
        select(SourceItem)
        .where(SourceItem.source_db_id == source.id)
        .options(source_item_content_options())
    )
    item_result = await db.execute(item_stmt)
    existing_items = {item.item_id: item for item in item_result.scalars().all()}

    active_item_ids = set()
    changed = 0
    if source.source_type == DiscoverSourceType.PODCAST.value:
        rss_url = parse_podcast_source_id(source.source_id)
        changed, active_item_ids = await refresh_ops.refresh_podcast_source_items(
            db=db,
            source=source,
            existing_items=existing_items,
            rss_url=rss_url,
        )
    elif source.source_type == DiscoverSourceType.READING.value:
        changed, active_item_ids = await refresh_ops.refresh_reading_source_items(
            db=db,
            source=source,
            existing_items=existing_items,
            builtin_local_provider=BUILTIN_LOCAL_PROVIDER,
            prepared_items=prepared_reading_items,
        )
    elif source.source_type == DiscoverSourceType.AUDIOBOOK.value:
        changed, active_item_ids = await refresh_ops.refresh_audiobook_source_items(
            db=db,
            source=source,
            existing_items=existing_items,
            builtin_local_provider=BUILTIN_LOCAL_PROVIDER,
        )
    else:
        raise ValueError("Unsupported source type in v1")

    stale_ids = [
        item.id
        for key, item in existing_items.items()
        if key not in active_item_ids
        and item.status != "inactive"
        and (item.detail_json or {}).get("storage_mode") != "managed"
        and not (
            source.source_type == DiscoverSourceType.READING.value
            and str(
                (item.detail_json if isinstance(item.detail_json, dict) else {}).get(
                    "source_format"
                )
                or ""
            ).lower()
            == "plain_text"
        )
    ]
    if stale_ids:
        result = await db.execute(
            update(SourceItem)
            .where(SourceItem.id.in_(stale_ids))
            .values(status="inactive", updated_at=utc_now())
        )
        changed += int(result.rowcount or 0)

    return changed


def parse_mode_capabilities(
    raw: Optional[Dict],
) -> Dict[LearningMode, ModeCapabilityState]:
    result: Dict[LearningMode, ModeCapabilityState] = {}
    if not isinstance(raw, dict):
        return result
    for mode in LearningMode:
        raw_value = raw.get(mode.value)
        if raw_value in {
            ModeCapabilityState.NATIVE.value,
            ModeCapabilityState.DERIVABLE.value,
            ModeCapabilityState.UNSUPPORTED.value,
        }:
            result[mode] = ModeCapabilityState(raw_value)
    return result


def _normalize_sort_datetime(value: datetime) -> datetime:
    return normalize_instant_for_ordering(value)


def _parse_datetime_value(value: Any) -> Optional[datetime]:
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None

    parsed = parse_datetime_string(raw)
    if parsed is not None:
        return parsed

    try:
        parsed = parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError):
        return None
    return _normalize_sort_datetime(parsed)


def _extract_date_token_datetime(value: Any) -> Optional[datetime]:
    if not isinstance(value, str):
        return None
    match = _DATE_TOKEN_PATTERN.search(value)
    if match is None:
        return None

    year = int(match.group(1))
    month = int(match.group(2))
    day = int(match.group(3))
    try:
        return datetime(year, month, day, tzinfo=UTC)
    except ValueError:
        return None


def _resolve_item_sort_datetime(item: SourceItem) -> Optional[datetime]:
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    published = _parse_datetime_value(detail.get("published_at"))
    if published is not None:
        return published

    title_date = _extract_date_token_datetime(item.title)
    if title_date is not None:
        return title_date

    return _extract_date_token_datetime(item.item_id)


def _sort_shelf_source_items(items: List[SourceItem]) -> List[SourceItem]:
    def _sort_key(item: SourceItem) -> tuple[datetime, datetime, int]:
        published_dt = _resolve_item_sort_datetime(
            item
        ) or normalize_instant_for_ordering(None)
        updated_dt_raw = item.updated_at or item.created_at
        updated_dt = (
            _normalize_sort_datetime(updated_dt_raw)
            if isinstance(updated_dt_raw, datetime)
            else normalize_instant_for_ordering(None)
        )
        return (published_dt, updated_dt, item.id)

    return sorted(items, key=_sort_key, reverse=True)


async def get_source_item_for_user_or_raise(
    db: AsyncSession, user_id: str, item_db_id: int
) -> SourceItemSummary:
    """Return admitted navigation metadata, never a complete content record."""
    stmt = (
        select(
            *source_item_summary_columns(for_navigation=True),
            ContentSource.source_id.label("read_source_id"),
            ContentSource.source_type.label("read_source_type"),
        )
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItem.id == item_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItem.status == "active")
        .where(ContentSource.status == "active")
    )
    result = await db.execute(stmt)
    row = result.mappings().first()
    if row is None:
        raise ValueError("Shelf item not found")
    item = source_item_summary_from_row(row)
    source = SimpleNamespace(
        source_id=row["read_source_id"], source_type=row["read_source_type"]
    )
    if (
        source.source_type == "reading"
        and source_item_format(item) != "plain_text"
        and not is_instance_library_reading_book(source, item)
    ):
        raise ValueError("Shelf item not found")
    return item


async def get_accessible_local_book_source_item(
    db: AsyncSession,
    *,
    user_id: str,
    local_book_id: str,
) -> SourceItemSummary | None:
    stmt = (
        select(
            *source_item_summary_columns(),
            ContentSource.source_id.label("read_source_id"),
            ContentSource.source_type.label("read_source_type"),
        )
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItem.item_id == local_book_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .limit(1)
    )
    result = await db.execute(stmt)
    row = result.mappings().first()
    if row is None:
        return None
    item = source_item_summary_from_row(row)
    source = SimpleNamespace(
        source_id=row["read_source_id"], source_type=row["read_source_type"]
    )
    if not is_instance_library_reading_book(source, item):
        return None
    return item


@dataclass(frozen=True)
class LocalBookIdentitySnapshot:
    """Small live identity, never an ORM row or an item metadata payload."""

    id: int
    active_epub_artifact_key: str | None
    source_format: str | None
    epub_filename: str | None
    filename: str | None
    storage_mode: str | None


def _accessible_local_book_identity_query(item_reference: str, *, user_id: str):
    detail = SourceItem.catalog_metadata_json
    identity_predicates = (
        SourceItem.item_id == item_reference,
        detail["local_book_id"].as_string() == item_reference,
        detail["indexed_epub_book_id"].as_string() == item_reference,
        detail["book_id"].as_string() == item_reference,
        detail["epub_filename"].as_string() == item_reference,
        detail["filename"].as_string() == item_reference,
    )
    identity_rank = case(
        (identity_predicates[0], 0),
        (identity_predicates[1], 1),
        (identity_predicates[2], 2),
        else_=3,
    )
    return (
        select(SourceItem, ContentSource)
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(or_(*identity_predicates))
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .order_by(identity_rank, SourceItem.id)
        .execution_options(populate_existing=True)
    )


async def _find_accessible_local_book_by_identity(
    db: AsyncSession,
    item_reference: str,
    *,
    user_id: str,
) -> tuple[SourceItem, ContentSource] | None:
    rows = await db.stream(
        _accessible_local_book_identity_query(
            item_reference, user_id=user_id
        ).execution_options(yield_per=1)
    )
    try:
        async for item, source in rows:
            if is_instance_library_reading_book(source, item):
                return item, source
        return None
    finally:
        await rows.close()


async def find_accessible_local_book_identity_snapshot(
    db: AsyncSession,
    item_reference: str,
    *,
    user_id: str,
) -> LocalBookIdentitySnapshot | None:
    """Use the same ranked identities and classification without hydrating books."""
    detail = SourceItem.catalog_metadata_json
    rows = await db.stream(
        _accessible_local_book_identity_query(item_reference, user_id=user_id)
        .with_only_columns(
            SourceItem.id,
            SourceItem.active_epub_artifact_key,
            SourceItem.item_type,
            ContentSource.source_id,
            ContentSource.source_type,
            # JSON key projections preserve scalar types on both databases. Text
            # casts would turn malformed numeric metadata into valid strings.
            detail["local_book_id"].label("local_book_id"),
            detail["source_format"].label("source_format"),
            detail["epub_filename"].label("epub_filename"),
            detail["filename"].label("filename"),
            detail["storage_mode"].label("storage_mode"),
        )
        .execution_options(autoflush=False, yield_per=16)
    )
    try:
        # A shared filename can match many admitted books. Keep the same ranked
        # first-valid policy without fetching that entire collision set into RAM.
        async for row in rows:
            classification = SimpleNamespace(
                item_type=row.item_type,
                detail_json={
                    "local_book_id": row.local_book_id,
                    "source_format": row.source_format,
                },
            )
            if not is_instance_library_reading_book(row, classification):
                continue
            return LocalBookIdentitySnapshot(
                id=row.id,
                active_epub_artifact_key=row.active_epub_artifact_key,
                source_format=source_item_format(classification),
                epub_filename=row.epub_filename
                if isinstance(row.epub_filename, str)
                else None,
                filename=row.filename if isinstance(row.filename, str) else None,
                storage_mode=row.storage_mode
                if isinstance(row.storage_mode, str)
                else None,
            )
        return None
    finally:
        await rows.close()


async def find_accessible_local_book_by_identity(
    db: AsyncSession,
    item_reference: str,
    *,
    user_id: str,
) -> SourceItem | None:
    """SQL-only live admission using the local-book owner's identity ranking.

    The returned ORM row belongs to the caller's short SQL phase; copy needed
    values before leaving it. This lookup never discovers or materializes files.
    """
    row = await _find_accessible_local_book_by_identity(
        db, item_reference, user_id=user_id
    )
    return row[0] if row is not None else None


async def _find_accessible_local_book_by_source_id(
    db: AsyncSession,
    source_id: str,
    *,
    user_id: str,
) -> tuple[SourceItem, ContentSource] | None:
    result = await db.execute(
        select(SourceItem, ContentSource)
        .join(SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItemUnit.source_id == source_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItemUnit.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
        .limit(1)
    )
    row = result.first()
    if row is None:
        return None
    item, source = row
    return (item, source) if is_instance_library_reading_book(source, item) else None


async def resolve_user_accessible_epub_filename(
    session_factory: AsyncSessionFactory,
    user_id: str,
    item_reference: str,
    *,
    source_id: str | None = None,
) -> Optional[str]:
    async def read_plan():
        async with open_async_session(session_factory) as db:
            row = (
                await _find_accessible_local_book_by_source_id(
                    db, source_id, user_id=user_id
                )
                if source_id
                else None
            )
            if row is None:
                row = await _find_accessible_local_book_by_identity(
                    db, item_reference, user_id=user_id
                )
            if row is None:
                return None
            item, _source = row
            if _local_book_index_blocks_reading(
                source_item_detail(item),
                has_active_artifact=bool(item.active_epub_artifact_key),
            ):
                return None
            # Conversion needs the complete immutable target only after admission
            # and readiness checks have succeeded, not during identity lookup.
            target = await get_source_item_content(db, item.id)
            return (
                local_book_epub_materialization(target) if target is not None else None
            )

    # No provider scan/hash to guess a private identity that the DB did not admit.
    plan = await read_plan()
    if plan is None:
        return None
    try:
        return await materialize_local_book_epub_in_sessions(
            session_factory, plan, user_id=user_id
        )
    except ValueError:
        return None


def _local_book_index_blocks_reading(
    detail: dict[str, Any],
    *,
    has_active_artifact: bool = False,
) -> bool:
    status = detail.get("index_status")
    return (
        not has_active_artifact
        and isinstance(status, str)
        and status in READING_INDEX_BLOCKING_STATUSES
    )


def is_local_epub_filename(filename: str) -> bool:
    return filename.startswith("local-cache/")


def is_local_epub_source_item(item: SourceItem) -> bool:
    if item.item_type != "book":
        return False
    if is_local_epub_filename(item.item_id):
        return True
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    if isinstance(detail.get("local_book_id"), str):
        return True
    epub_filename = detail.get("epub_filename")
    if isinstance(epub_filename, str) and is_local_epub_filename(epub_filename):
        return True
    filename = detail.get("filename")
    return isinstance(filename, str) and is_local_epub_filename(filename)


def _local_book_record_from_source_item(item: SourceItem) -> LocalBookRecord:
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    return local_book_record_from_metadata(
        detail=detail, title=item.title, size_bytes=item.size_bytes
    )


def local_book_record_from_metadata(
    *, detail: dict[str, Any], title: str, size_bytes: int | None
) -> LocalBookRecord:
    """Resolve a local file record from plain metadata, suitable for a worker thread."""
    source_format = detail.get("source_format")
    local_book_id = detail.get("local_book_id")
    if not isinstance(local_book_id, str) or not local_book_id.strip():
        raise ValueError("Shelf item is not a local book")
    if not isinstance(source_format, str) or not source_format.strip():
        raise ValueError("Local book source format is missing")

    source_path = _local_book_source_path_from_detail(detail)
    if source_path is None:
        raise ValueError("Local book source path is missing")
    root = _local_book_root_from_detail(detail, source_path)
    folder = source_path.parent
    size_bytes = (
        source_path.stat().st_size if source_path.is_file() else size_bytes or 0
    )
    return LocalBookRecord(
        id=local_book_id,
        root=root,
        folder=folder,
        title=title,
        author=detail.get("author") if isinstance(detail.get("author"), str) else None,
        language=detail.get("lang") if isinstance(detail.get("lang"), str) else None,
        formats=(
            LocalBookFormat(
                source_format.lower().lstrip("."),
                source_path,
                size_bytes,
            ),
        ),
        primary_format=source_format.lower().lstrip("."),
        primary_path=source_path,
        cover_path=None,
        metadata_path=None,
        status=detail.get("status")
        if isinstance(detail.get("status"), str)
        else "ready",
        library_root_kind=(
            detail.get("library_root_kind")
            if isinstance(detail.get("library_root_kind"), str)
            else "canonical"
        ),
        library_folder_key=(
            detail.get("library_folder_key")
            if isinstance(detail.get("library_folder_key"), str)
            else None
        ),
        library_rel_path=(
            detail.get("library_rel_path")
            if isinstance(detail.get("library_rel_path"), str)
            else None
        ),
        original_parent_dirs=tuple(
            value
            for value in detail.get("original_parent_dirs", [])
            if isinstance(value, str)
        )
        if isinstance(detail.get("original_parent_dirs"), list)
        else (),
    )


def _local_book_source_path_from_detail(detail: dict[str, Any]) -> Path | None:
    rel_path = _safe_library_relative_path(detail.get("library_rel_path"))
    library_root = getattr(content_paths, "library", None)
    if library_root is None:
        return None
    root = Path(library_root).expanduser().resolve()
    if rel_path is not None:
        candidate = (root / rel_path).resolve()
        if not candidate.is_relative_to(root):
            return None
        return candidate

    source_path_raw = detail.get("source_path")
    if not isinstance(source_path_raw, str) or not source_path_raw.strip():
        return None
    candidate = Path(source_path_raw).expanduser().resolve()
    if not candidate.is_relative_to(root):
        return None
    return candidate


def _local_book_root_from_detail(detail: dict[str, Any], source_path: Path) -> Path:
    library_root = getattr(content_paths, "library", None)
    if library_root is None:
        return source_path.parent
    root = Path(library_root).expanduser().resolve()
    try:
        rel_path = source_path.resolve().relative_to(root)
    except (OSError, ValueError):
        return source_path.parent
    if not rel_path.parts:
        return root
    return root / rel_path.parts[0]


def _safe_library_relative_path(value: Any) -> Path | None:
    if not isinstance(value, str) or not value.strip():
        return None
    path = Path(value)
    if path.is_absolute() or any(part in {"", ".."} for part in path.parts):
        return None
    return path


def _local_materialization_fingerprint(item: SourceItem, detail: dict[str, Any]) -> str:
    payload = {
        "checksum": item.checksum,
        "filename": "local-materialization",
        "size_bytes": item.size_bytes,
        "source_format": detail.get("source_format"),
        "local_book_materialization_version": LOCAL_BOOK_MATERIALIZATION_VERSION,
        **current_epub_schema_identity(),
    }
    encoded = json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


@dataclass(frozen=True)
class LocalBookEpubMaterialization:
    item_db_id: int
    item_id: str
    title: str
    size_bytes: int | None
    checksum: str | None
    detail: str


@dataclass(frozen=True)
class PreparedLocalBookEpub:
    filename: str | None = None
    cover: LocalBookCoverResult | None = None
    error: str | None = None


def local_book_epub_materialization(item: SourceItem) -> LocalBookEpubMaterialization:
    return LocalBookEpubMaterialization(
        item_db_id=item.id,
        item_id=item.item_id,
        title=item.title,
        size_bytes=item.size_bytes,
        checksum=item.checksum,
        detail=json.dumps(item.detail_json or {}, sort_keys=True),
    )


def prepare_local_book_epub(
    plan: LocalBookEpubMaterialization,
) -> PreparedLocalBookEpub:
    """File-only phase: no ORM values or database session may enter this worker."""
    detail = json.loads(plan.detail)
    record = local_book_record_from_metadata(
        detail=detail, title=plan.title, size_bytes=plan.size_bytes
    )
    try:
        filename = ensure_local_book_epub(
            record,
            converted_epub_dir=content_paths.converted_epub_cache,
            converter_binary=settings.EBOOK_CONVERT_BINARY,
            timeout_seconds=settings.EBOOK_CONVERT_TIMEOUT_SECONDS,
        )
    except BookConversionError as exc:
        return PreparedLocalBookEpub(error=str(exc))

    existing_cover_metadata = (
        detail.get("cover") if isinstance(detail.get("cover"), dict) else None
    )
    try:
        cover = prepare_local_book_cover(
            record, existing_metadata=existing_cover_metadata
        )
    except Exception:
        logger.warning(
            "Local book cover preparation failed after materialization", exc_info=True
        )
        cover = None
    return PreparedLocalBookEpub(filename=filename, cover=cover)


def _materialized_local_book_detail(
    detail: dict[str, Any], prepared: PreparedLocalBookEpub
) -> dict[str, Any]:
    """Exact successful publication, also used to recognize an identical peer read."""
    result = dict(detail)
    if prepared.cover is not None:
        if prepared.cover.metadata:
            result["cover"] = dict(prepared.cover.metadata)
        else:
            result.pop("cover", None)
    result["epub_filename"] = prepared.filename
    result["metadata_status"] = "ready"
    result["metadata_message"] = None
    return result


def _apply_local_book_epub(item: SourceItem, prepared: PreparedLocalBookEpub) -> None:
    detail = dict(item.detail_json) if isinstance(item.detail_json, dict) else {}
    if prepared.error is not None:
        message = prepared.error
        now = utc_now()
        detail["index_status"] = "failed"
        detail["index_error"] = message
        detail["index_fingerprint"] = _local_materialization_fingerprint(item, detail)
        detail["metadata_status"] = "failed"
        detail["metadata_message"] = message
        detail["indexed_at"] = now.isoformat()
        item.detail_json = detail
        item.updated_at = now
        return
    if prepared.cover is not None:
        item.cover_url = prepared.cover.cover_url
    item.detail_json = _materialized_local_book_detail(detail, prepared)
    capabilities = (
        dict(item.capabilities_json) if isinstance(item.capabilities_json, dict) else {}
    )
    capabilities[LearningMode.READING.value] = ModeCapabilityState.NATIVE.value
    capabilities[LearningMode.SENTENCE_STUDY.value] = ModeCapabilityState.NATIVE.value
    item.capabilities_json = capabilities


async def materialize_local_book_epub(
    db: AsyncSession,
    item: SourceItem,
    *,
    commit: bool = True,
    user_id: str | None = None,
) -> str:
    """Index-owner adapter; caller must release prior reads before file work."""
    prepared = await run_in_threadpool(
        prepare_local_book_epub, local_book_epub_materialization(item)
    )
    _apply_local_book_epub(item, prepared)
    if commit:
        await db.commit()
        if user_id:
            await cache_service.bump_version("content", user_id)
    else:
        await db.flush()
    if prepared.error is not None:
        raise ValueError(prepared.error)
    assert prepared.filename is not None
    return prepared.filename


async def materialize_local_book_epub_in_sessions(
    session_factory: AsyncSessionFactory,
    plan: LocalBookEpubMaterialization,
    *,
    user_id: str,
) -> str:
    prepared = await run_in_threadpool(prepare_local_book_epub, plan)
    published_plan = (
        replace(
            plan,
            detail=json.dumps(
                _materialized_local_book_detail(json.loads(plan.detail), prepared),
                sort_keys=True,
            ),
        )
        if prepared.error is None
        else None
    )
    changed = False
    async with open_async_session(session_factory) as db:
        statement = (
            select(SourceItem, ContentSource)
            .options(source_item_content_options())
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(SourceItem.id == plan.item_db_id)
            .where(accessible_indexed_item_clause(user_id))
        )
        row = (
            await db.execute(with_for_update_if_supported(statement, db, of=SourceItem))
        ).first()
        # A PostgreSQL item-lock wait may outlive the statement's membership
        # snapshot. Removal uses the same lock; read admission again under it.
        still_admitted = row is not None and await db.scalar(
            select(active_library_entry_clause(user_id, item_id=plan.item_db_id))
        )
        if (
            not still_admitted
            or row.SourceItem.status != "active"
            or row.ContentSource.status != "active"
            or not is_instance_library_reading_book(row.ContentSource, row.SourceItem)
        ):
            raise ApplicationError(
                code="content.local_book_unavailable",
                status_code=404,
                safe_message="The local book is unavailable.",
            )
        item = row.SourceItem
        # A peer may finish the same first-read publication while file work is
        # outside the pool. Only the exact successful result is interchangeable;
        # never relax source identity, access, or unrelated metadata checks.
        if local_book_epub_materialization(item) not in (plan, published_plan):
            raise ApplicationError(
                code="content.local_book_changed",
                status_code=409,
                safe_message="The local book changed. Reopen it and try again.",
            )
        _apply_local_book_epub(item, prepared)
        changed = db.is_modified(item, include_collections=False)
        if changed:
            await db.commit()
    if changed:
        await cache_service.bump_version("content", user_id)
    if prepared.error is not None:
        raise ValueError(prepared.error)
    assert prepared.filename is not None
    return prepared.filename


def source_item_content_revision(item: SourceItem) -> str | None:
    return item.active_epub_artifact_key or item.checksum or None


def build_local_open_targets(item: SourceItem) -> dict[str, OpenItemResponse]:
    """Publish only verified, revision-bound navigation; never processing authority."""
    if not source_item_content_revision(item):
        return {}
    targets = {}
    for mode in LearningMode:
        try:
            targets[mode.value] = build_open_payload(item, mode)
        except ValueError:
            continue
    return targets


def build_open_payload(
    item: SourceItem | SourceItemSummary, mode: LearningMode
) -> OpenItemResponse:
    capabilities = parse_mode_capabilities(item.capabilities_json)
    if capabilities.get(mode) not in {
        ModeCapabilityState.NATIVE,
        ModeCapabilityState.DERIVABLE,
    }:
        raise ValueError("Unsupported mode")
    detail = source_item_detail(item)
    if (
        item.item_type == "book"
        and mode in {LearningMode.READING, LearningMode.SENTENCE_STUDY}
        and str(detail.get("source_format") or "").lower() != "plain_text"
    ):
        status = detail.get("index_status")
        if status in {"discovered", "queued", "indexing"}:
            raise ValueError("Book is still being indexed")
        if status == "failed":
            raise ValueError("Book couldn't be indexed")
        if not isinstance(detail.get("local_book_id"), str):
            raise ValueError("Local book source cannot be verified")
        if status == "too_many_units" and mode == LearningMode.SENTENCE_STUDY:
            raise ValueError("Book is too large for Sentence Study indexing")
    return _build_open_route(item, mode).model_copy(
        update={
            "canonical_source_id": item.item_id,
            "document_revision": source_item_content_revision(item),
        }
    )


def _build_open_route(
    item: SourceItem | SourceItemSummary, mode: LearningMode
) -> OpenItemResponse:
    detail = source_item_detail(item)
    episode_id = detail.get("episode_id")
    feed_id = detail.get("feed_id")
    if item.item_type == "podcast_episode" and isinstance(episode_id, int):
        if mode == LearningMode.PODCAST_NORMAL and isinstance(feed_id, int):
            return OpenItemResponse(
                path=f"/podcast/feed/{feed_id}",
                query={"resume_episode": str(episode_id)},
            )
        if mode == LearningMode.PODCAST_INTENSIVE:
            return OpenItemResponse(
                path=f"/player/podcast/{episode_id}",
                query={"mode": LearningMode.PODCAST_INTENSIVE.value},
            )
    if item.item_type == "book":
        book_reference = (
            detail.get("epub_filename")
            if isinstance(detail.get("epub_filename"), str)
            else item.item_id
        )
        if mode == LearningMode.READING:
            return OpenItemResponse(path="/reading", query={"book_id": book_reference})
        if mode == LearningMode.SENTENCE_STUDY:
            return OpenItemResponse(
                path="/sentence-study", query={"book_id": book_reference}
            )
    if item.item_type == "audiobook_book":
        if mode == LearningMode.AUDIOBOOK_CASUAL:
            return OpenItemResponse(
                path=f"/audiobook/{item.item_id}",
                query={},
            )
        if mode == LearningMode.AUDIOBOOK_TIMELINE:
            return OpenItemResponse(
                path=f"/player/audiobook/{item.item_id}",
                query={"mode": LearningMode.AUDIOBOOK_TIMELINE.value},
            )
    raise ValueError("Unsupported mode for this item")
