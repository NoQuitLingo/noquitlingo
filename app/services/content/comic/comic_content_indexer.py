from typing import Any
from app.language_core.material import material_language

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import ContentIndexState, ContentSource, SourceItem
from app.services.content.index.content_index_repository import upsert_source_item_unit
from app.services.content.reading.visual_reading_library_service import (
    normalize_comic_problem_reason,
)
from app.services.content_providers.comic.manifest_builder import (
    build_comic_capabilities,
)
from app.services.content_providers.comic.provider import ComicProvider


BUILTIN_VISUAL_READING_SOURCE_ID = "builtin:visual-reading:local"
BUILTIN_VISUAL_READING_SOURCE_SUMMARY = (
    "Auto-managed local comics and image-page EPUB resources."
)


async def ensure_builtin_visual_reading_source(db: AsyncSession) -> ContentSource:
    source = await db.scalar(
        select(ContentSource).where(
            ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID
        )
    )
    detail_json = {
        "provider": "builtin_local",
        "supports": [],
        "auto_managed": True,
        "allow_unsubscribe": False,
    }
    if source is None:
        source = ContentSource(
            source_id=BUILTIN_VISUAL_READING_SOURCE_ID,
            source_type="visual-reading",
            title="Local Comic Library",
            summary=BUILTIN_VISUAL_READING_SOURCE_SUMMARY,
            detail_json=detail_json,
            status="active",
        )
        db.add(source)
        await db.flush()
        return source

    source.source_type = "visual-reading"
    source.title = "Local Comic Library"
    source.summary = BUILTIN_VISUAL_READING_SOURCE_SUMMARY
    source.detail_json = detail_json
    source.status = "active"
    source.updated_at = utc_now()
    await db.flush()
    return source


def _as_int(value: Any) -> int:
    try:
        return max(int(value or 0), 0)
    except (TypeError, ValueError):
        return 0


def _comic_item_id(book: dict[str, Any], index: int) -> str:
    for key in ("id", "item_id", "filename"):
        value = book.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return f"comic-{index}"


async def _source_items_by_id(
    db: AsyncSession, source_id: int
) -> dict[str, SourceItem]:
    result = await db.execute(
        select(SourceItem).where(SourceItem.source_db_id == source_id)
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
        select(ContentIndexState).where(ContentIndexState.scope == "visual-reading")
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


async def scan_comic_content() -> list[dict[str, Any]]:
    """Read catalog metadata without acquiring a business database session."""
    return await run_in_threadpool(lambda: ComicProvider().list_books())


async def index_comic_content(
    db: AsyncSession,
    *,
    generation: int,
    books: list[dict[str, Any]],
) -> dict[str, Any]:
    """Publish prepared metadata in the caller's transaction; never scan files."""
    await db.flush()
    source = await ensure_builtin_visual_reading_source(db)
    existing_items = await _source_items_by_id(db, source.id)
    capabilities = build_comic_capabilities()
    active_item_ids: set[str] = set()
    stats = {
        "items": len(books),
        "indexed_items": 0,
        "indexed_units": 0,
        "stale_items": 0,
    }

    for index, raw_book in enumerate(books):
        if not isinstance(raw_book, dict):
            continue
        book = dict(raw_book)
        item_id = _comic_item_id(book, index)
        active_item_ids.add(item_id)
        item = existing_items.get(item_id)
        if (
            item is not None
            and (item.catalog_metadata_json or {}).get("storage_mode") == "managed"
        ):
            continue
        filename = (
            book.get("filename") if isinstance(book.get("filename"), str) else None
        )
        page_count = _as_int(book.get("page_count"))
        metadata = (
            book.get("metadata") if isinstance(book.get("metadata"), dict) else {}
        )
        metadata = dict(metadata)
        error = (
            metadata.get("error") if isinstance(metadata.get("error"), str) else None
        )
        problem_reason = normalize_comic_problem_reason(
            page_count=page_count,
            error=error,
        )
        index_status = "unreadable" if problem_reason else "indexed"
        detail_json = {
            "filename": filename,
            "format": book.get("format"),
            "page_count": page_count,
            **material_language(
                book.get("document_revision"), tags=[metadata.get("language")]
            ),
            "document_revision": book.get("document_revision"),
            "cover_asset_path": book.get("cover_asset_path"),
            "metadata": metadata,
            "index_status": index_status,
            "indexed_generation": generation,
            "indexed_at": utc_now().isoformat(),
        }
        cover_metadata = book.get("cover")
        if isinstance(cover_metadata, dict):
            detail_json["cover"] = dict(cover_metadata)
        if problem_reason:
            detail_json["problem_reason"] = problem_reason

        if item is None:
            item = SourceItem(
                source_db_id=source.id,
                item_id=item_id,
                title=str(book.get("title") or filename or item_id),
                cover_url=book.get("thumbnail_url"),
                summary=(f"{page_count} pages" if page_count > 0 else error),
                item_type="comic_book",
                status="active",
                capabilities_json=capabilities,
                detail_json=detail_json,
                resources_json={},
            )
            db.add(item)
            await db.flush()
        else:
            item.title = str(book.get("title") or filename or item_id)
            item.cover_url = book.get("thumbnail_url")
            item.summary = f"{page_count} pages" if page_count > 0 else error
            item.item_type = "comic_book"
            item.status = "active"
            item.capabilities_json = capabilities
            item.detail_json = detail_json
            item.resources_json = {}
            item.updated_at = utc_now()
            await db.flush()

        stats["indexed_items"] += 1
        if problem_reason:
            continue

        await upsert_source_item_unit(
            db,
            source_item_id=item.id,
            unit_index=0,
            payload={
                "source_id": f"comic:{item_id}:0",
                "source_type": "comic",
                "title": item.title,
                "preview": f"{page_count} pages",
                "progress_unit": "page",
                "progress_total": page_count,
                "content_profile": "image_pages",
                "capabilities_json": capabilities,
                "detail_json": detail_json,
                "status": "active",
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
