from dataclasses import dataclass
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import ContentIndexState, ContentSource, SourceItem
from app.services.content.index.content_index_repository import upsert_source_item_unit
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)
from app.services.content_providers.audiobook_provider import AudiobookProvider


BUILTIN_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:local"


def _audiobook_mode_capabilities() -> dict[str, str]:
    return {
        "reading": "unsupported",
        "sentence_study": "unsupported",
        "podcast_normal": "unsupported",
        "podcast_intensive": "unsupported",
        "audiobook_casual": "native",
        "audiobook_timeline": "derivable",
    }


async def ensure_builtin_audiobook_source(db: AsyncSession) -> ContentSource:
    source = await db.scalar(
        select(ContentSource).where(
            ContentSource.source_id == BUILTIN_AUDIOBOOK_SOURCE_ID
        )
    )
    detail_json = {
        "provider": "builtin_local",
        "supports": ["audiobook_casual", "audiobook_timeline"],
        "auto_managed": True,
        "allow_unsubscribe": False,
    }
    if source is None:
        source = ContentSource(
            source_id=BUILTIN_AUDIOBOOK_SOURCE_ID,
            source_type="audiobook",
            title="Audiobook Library",
            summary="Auto-managed audiobook resources.",
            detail_json=detail_json,
            status="active",
        )
        db.add(source)
        await db.flush()
        return source

    source.source_type = "audiobook"
    source.title = "Audiobook Library"
    source.summary = "Auto-managed audiobook resources."
    source.detail_json = detail_json
    source.status = "active"
    source.updated_at = utc_now()
    await db.flush()
    return source


async def _source_items_by_id(
    db: AsyncSession, source_db_id: int
) -> dict[str, SourceItem]:
    result = await db.execute(
        select(SourceItem).where(SourceItem.source_db_id == source_db_id)
    )
    return {item.item_id: item for item in result.scalars().all()}


async def _cleanup_stale_source_items(
    db: AsyncSession,
    *,
    source_db_id: int,
    active_item_ids: set[str],
    generation: int,
) -> int:
    state = await db.scalar(
        select(ContentIndexState).where(ContentIndexState.scope == "audiobook")
    )
    if state is None or int(state.generation or 0) != generation:
        return 0
    result = await db.execute(
        update(SourceItem)
        .where(SourceItem.source_db_id == source_db_id)
        .where(
            func.coalesce(
                SourceItem.catalog_metadata_json["storage_mode"].as_string(), ""
            )
            != "managed"
        )
        .where(SourceItem.status != "inactive")
        .where(SourceItem.item_id.not_in(active_item_ids or {"__none__"}))
        .values(status="inactive", updated_at=utc_now())
    )
    await db.flush()
    return int(result.rowcount or 0)


def _progress_total(track: dict[str, Any]) -> int:
    try:
        start = float(track.get("start_time") or 0)
        end_raw = track.get("end_time")
        if end_raw is None:
            return 0
        end = float(end_raw)
    except (TypeError, ValueError):
        return 0
    return max(int(round(end - start)), 0)


@dataclass(frozen=True)
class AudiobookIndexScan:
    books: list[tuple[dict[str, Any], list[dict[str, Any]]]]
    items: int
    skipped: int
    capabilities: dict[str, bool]


def _scan_audiobook_library() -> AudiobookIndexScan:
    provider = AudiobookProvider()
    books = provider.list_audiobooks()
    prepared_books = []
    skipped = 0
    for raw_book in books:
        if not isinstance(raw_book, dict):
            continue
        book = dict(raw_book)
        item_id = book.get("id")
        if not isinstance(item_id, str) or not item_id.strip():
            skipped += 1
            continue
        book["id"] = item_id.strip()
        prepared_books.append((book, provider.get_tracks(book["id"])))
    return AudiobookIndexScan(
        books=prepared_books,
        items=len(books),
        skipped=skipped,
        capabilities=(
            provider.get_capabilities() if hasattr(provider, "get_capabilities") else {}
        ),
    )


async def scan_audiobook_content() -> AudiobookIndexScan:
    """Read catalog and track metadata before opening the publication session."""
    return await run_in_threadpool(_scan_audiobook_library)


async def index_audiobook_content(
    db: AsyncSession,
    *,
    generation: int,
    scan: AudiobookIndexScan,
) -> dict[str, Any]:
    """Publish prepared metadata in the caller's transaction; never scan files."""
    await db.flush()
    source = await ensure_builtin_audiobook_source(db)
    existing_items = await _source_items_by_id(db, source.id)
    active_item_ids: set[str] = set()
    mode_capabilities = _audiobook_mode_capabilities()
    stats = {
        "items": scan.items,
        "indexed_items": 0,
        "indexed_units": 0,
        "skipped": scan.skipped,
        "stale_items": 0,
    }

    for book, tracks in scan.books:
        item_id = book["id"]
        item = existing_items.get(item_id)
        if (
            item is not None
            and (item.catalog_metadata_json or {}).get("storage_mode") == "managed"
        ):
            # Explicit publication owns both the item and its stable units, even
            # if a legacy acquisition directory happens to have the same ID.
            active_item_ids.add(item_id)
            continue
        managed = bool(book.get("managed"))
        managed_fingerprint = (
            str(book.get("_managed_fingerprint") or "") if managed else None
        )
        if managed and len(managed_fingerprint or "") != 64:
            stats["skipped"] += 1
            continue
        active_item_ids.add(item_id)
        detail_json = {
            "book_id": item_id,
            "canonical_id": None if managed else book.get("canonical_id"),
            "author": book.get("author"),
            "narrator": book.get("narrator"),
            "publisher": book.get("publisher"),
            "language": book.get("language"),
            "has_subtitles": bool(book.get("has_subtitles")),
            "track_statuses": dict(book.get("track_statuses") or {}),
            "description": book.get("description"),
            "track_count": book.get("track_count") or len(tracks),
            "transcript_status": book.get("transcript_status"),
            "index_status": "indexed" if tracks else "no_tracks",
            "indexed_generation": generation,
            "indexed_at": utc_now().isoformat(),
            **(
                {"ingest_origin": "user_upload", "manifest_version": 1}
                if managed
                else {}
            ),
        }
        desired_status = (
            "active"
            if not managed or (item is not None and item.status == "active")
            else "processing"
        )
        if item is None:
            item = SourceItem(
                source_db_id=source.id,
                item_id=item_id,
                title=str(book.get("title") or item_id),
                cover_url=book.get("cover_image_url"),
                summary=book.get("description") or "Local audiobook resource",
                item_type="audiobook_book",
                checksum=managed_fingerprint,
                status=desired_status,
                capabilities_json=mode_capabilities,
                detail_json=detail_json,
                resources_json={"native": []},
            )
            db.add(item)
            await db.flush()
        else:
            item.title = str(book.get("title") or item_id)
            item.cover_url = book.get("cover_image_url")
            item.summary = book.get("description") or "Local audiobook resource"
            item.item_type = "audiobook_book"
            item.checksum = managed_fingerprint
            item.status = desired_status
            item.capabilities_json = mode_capabilities
            item.detail_json = detail_json
            item.resources_json = {"native": []}
            item.updated_at = utc_now()
            await db.flush()

        stats["indexed_items"] += 1
        for track in tracks:
            track_index = int(track.get("index") or 0)
            track_detail = {
                "book_id": item_id,
                "track_id": build_local_audiobook_track_id(item_id, track_index),
                "track_index": track_index,
                "display_order": track_index,
                "title": track.get("title"),
                "has_subtitles": bool(track.get("has_subtitles")),
                "start_time": track.get("start_time") or 0,
                "end_time": track.get("end_time"),
                "availability": "available",
            }
            await upsert_source_item_unit(
                db,
                source_item_id=item.id,
                unit_index=track_index,
                payload={
                    "source_id": build_audiobook_source_id(item_id, track_index),
                    "source_type": "audiobook",
                    "title": str(track.get("title") or f"Track {track_index + 1}"),
                    "preview": None,
                    "progress_unit": "time",
                    "progress_total": _progress_total(track),
                    "content_profile": "audio_timeline",
                    "capabilities_json": scan.capabilities,
                    "detail_json": track_detail,
                    "status": desired_status,
                },
                generation=generation,
            )
            stats["indexed_units"] += 1

    stats["stale_items"] = await _cleanup_stale_source_items(
        db,
        source_db_id=source.id,
        active_item_ids=active_item_ids,
        generation=generation,
    )
    await db.flush()
    return stats
