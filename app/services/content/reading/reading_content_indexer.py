import hashlib
import json
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import ContentSource, DownloadRecord, SourceItem
from app.services.content.index.content_index_repository import (
    cleanup_stale_units,
    upsert_source_item_unit,
)
from app.services.content.reading.epub_index_builder import build_epub_unit_index_entries
from app.services.content.reading.local_book_library import CONVERTIBLE_FORMATS
from app.services.content.subscription.source_subscription_service import materialize_local_book_epub
from app.services.content_providers.epub_provider import EpubProvider


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
EPUB_UNIT_MODEL_VERSION = 2


def _detail_dict(item: SourceItem) -> dict[str, Any]:
    return dict(item.detail_json) if isinstance(item.detail_json, dict) else {}


def _resolve_epub_filename(item: SourceItem) -> str | None:
    detail = _detail_dict(item)
    for key in ("epub_filename", "filename"):
        value = detail.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    item_id = item.item_id or ""
    if item_id.endswith(".epub") or item_id.startswith("local-cache/"):
        return item_id
    return None


def _should_materialize_local_epub(item: SourceItem) -> bool:
    detail = _detail_dict(item)
    source_format = str(detail.get("source_format") or "").lower()
    return isinstance(detail.get("local_book_id"), str) and source_format in {
        "epub",
        *CONVERTIBLE_FORMATS,
    }


def _has_failed_local_materialization(item: SourceItem) -> bool:
    detail = _detail_dict(item)
    return (
        isinstance(detail.get("local_book_id"), str)
        and detail.get("index_status") == "failed"
    )


async def refresh_builtin_reading_source_items(db: AsyncSession) -> int:
    from app.services.content.subscription.source_subscription_service import (
        refresh_builtin_local_source_items,
    )

    return await refresh_builtin_local_source_items(
        db,
        BUILTIN_READING_SOURCE_ID,
        commit=False,
    )


def _fingerprint(item: SourceItem, filename: str) -> str:
    detail = _detail_dict(item)
    payload = {
        "checksum": item.checksum,
        "filename": filename,
        "size_bytes": item.size_bytes,
        "source_format": detail.get("source_format"),
        "epub_unit_model_version": EPUB_UNIT_MODEL_VERSION,
    }
    encoded = json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


async def _has_completed_server_download(db: AsyncSession, item: SourceItem) -> bool:
    record_id = await db.scalar(
        select(DownloadRecord.id)
        .where(DownloadRecord.item_db_id == item.id)
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(DownloadRecord.status == "completed")
        .limit(1)
    )
    return record_id is not None


def _build_entries_for_filename(filename: str) -> tuple[str, list[dict[str, Any]]]:
    provider = EpubProvider()
    book_id = provider.get_book_id(filename) or filename
    return book_id, build_epub_unit_index_entries(provider, filename)


def _extract_epub_parse_detail(
    entries: list[dict[str, Any]],
) -> tuple[str | None, dict[str, Any] | None]:
    for entry in entries:
        detail = entry.get("detail_json")
        if not isinstance(detail, dict):
            continue
        status = detail.get("epub_parse_quality_status")
        report = detail.get("epub_parse_report")
        if isinstance(report, dict) and report:
            quality_status = (
                status if isinstance(status, str) else report.get("quality_status")
            )
            return (quality_status if isinstance(quality_status, str) else None), report
        if isinstance(status, str):
            return status, None
    return None, None


def _set_index_detail(
    item: SourceItem,
    *,
    status: str,
    filename: str | None = None,
    book_id: str | None = None,
    fingerprint: str | None = None,
    error: str | None = None,
    epub_parse_quality_status: str | None = None,
    epub_parse_report: dict[str, Any] | None = None,
) -> None:
    detail = _detail_dict(item)
    detail["index_status"] = status
    detail["indexed_at"] = utc_now().isoformat()
    if filename:
        detail["epub_filename"] = filename
    if book_id:
        detail["indexed_epub_book_id"] = book_id
    detail["epub_unit_model_version"] = EPUB_UNIT_MODEL_VERSION
    if fingerprint:
        detail["index_fingerprint"] = fingerprint
    if epub_parse_quality_status:
        detail["epub_parse_quality_status"] = epub_parse_quality_status
    else:
        detail.pop("epub_parse_quality_status", None)
    if epub_parse_report:
        detail["epub_parse_report"] = epub_parse_report
    else:
        detail.pop("epub_parse_report", None)
    if error:
        detail["index_error"] = error
    else:
        detail.pop("index_error", None)
    item.detail_json = detail
    item.updated_at = utc_now()


async def index_reading_content(
    db: AsyncSession,
    *,
    generation: int,
) -> dict[str, Any]:
    await db.flush()
    refreshed_source_items = await refresh_builtin_reading_source_items(db)
    rows = await db.execute(
        select(SourceItem, ContentSource)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
    )
    items = rows.all()
    source_item_ids = [item.id for item, _source in items]
    stats = {
        "items": len(items),
        "indexed_items": 0,
        "indexed_units": 0,
        "skipped": 0,
        "failed": 0,
        "refreshed_source_items": refreshed_source_items,
    }

    for item, source in items:
        filename = _resolve_epub_filename(item)
        if (
            not filename
            and source.source_id == BUILTIN_READING_SOURCE_ID
            and _should_materialize_local_epub(item)
            and not _has_failed_local_materialization(item)
        ):
            try:
                filename = await materialize_local_book_epub(
                    db=db,
                    item=item,
                    commit=False,
                )
            except ValueError as exc:
                _set_index_detail(item, status="failed", error=str(exc))
                stats["failed"] += 1
                continue

        if not filename:
            if (
                source.source_id == BUILTIN_READING_SOURCE_ID
                and _has_failed_local_materialization(item)
            ):
                stats["skipped"] += 1
                continue
            status = (
                "pending_materialization"
                if source.source_id == BUILTIN_READING_SOURCE_ID
                else "not_ready"
            )
            _set_index_detail(item, status=status)
            stats["skipped"] += 1
            continue

        if source.source_id != BUILTIN_READING_SOURCE_ID:
            if not await _has_completed_server_download(db, item):
                _set_index_detail(item, status="not_downloaded", filename=filename)
                stats["skipped"] += 1
                continue

        try:
            book_id, entries = await run_in_threadpool(
                _build_entries_for_filename, filename
            )
        except Exception as exc:
            _set_index_detail(item, status="failed", filename=filename, error=str(exc))
            stats["failed"] += 1
            continue

        current_fingerprint = _fingerprint(item, filename)
        parse_quality_status, parse_report = _extract_epub_parse_detail(entries)
        for entry in entries:
            await upsert_source_item_unit(
                db,
                source_item_id=item.id,
                unit_index=int(entry["unit_index"]),
                payload=entry,
                generation=generation,
            )
            stats["indexed_units"] += 1
        _set_index_detail(
            item,
            status="indexed",
            filename=filename,
            book_id=book_id,
            fingerprint=current_fingerprint,
            epub_parse_quality_status=parse_quality_status,
            epub_parse_report=parse_report,
        )
        stats["indexed_items"] += 1

    await cleanup_stale_units(
        db,
        scope="reading",
        source_item_ids=source_item_ids,
        generation=generation,
    )
    await db.flush()
    return stats
