from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import (
    ContentProgress,
    ContentSource,
    DownloadRecord,
    SourceItem,
    SourceItemUnit,
)
from app.services.core.source_id import parse_source_id
from app.services.content.core.cover_resource_service import (
    build_payload_cover_url,
    ensure_shelf_cover_resource,
)
from app.services.content.core.content_catalog_service import (
    EPUB_UNIT_METADATA_FIELDS,
    build_content_progress_payload,
)
from app.services.content.reading.epub_unit_migration import (
    EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
)
from app.services.content.reading.visual_reading_library_service import (
    _derive_card_state,
    _problem_label,
    _progress_info,
    _progress_payload,
    _sort_key,
    normalize_comic_problem_reason,
)


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
BUILTIN_VISUAL_READING_SOURCE_ID = "builtin:visual-reading:local"
READING_INDEX_PENDING_STATUSES = {"discovered", "queued", "indexing"}
PLAIN_TEXT_SOURCE_FORMAT = "plain_text"


def _detail(item: SourceItem) -> dict[str, Any]:
    return dict(item.detail_json) if isinstance(item.detail_json, dict) else {}


def _owner_matches(detail: dict[str, Any], user_id: str) -> bool:
    owner_user_id = detail.get("owner_user_id")
    return isinstance(owner_user_id, str) and owner_user_id == user_id


def _filename(item: SourceItem) -> str:
    detail = _detail(item)
    for key in ("epub_filename", "filename"):
        value = detail.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return item.item_id


def _current_epub_migration_blocker(item: SourceItem) -> dict[str, Any] | None:
    if item.active_epub_artifact_key:
        return None
    detail = _detail(item)
    try:
        policy_version = int(detail.get("epub_reference_migration_policy_version") or 0)
    except (TypeError, ValueError):
        policy_version = 0
    if (
        detail.get("index_status") != "migration_blocked"
        or policy_version != EPUB_REFERENCE_MIGRATION_POLICY_VERSION
    ):
        return None
    return {
        "code": "epub_migration_blocked",
        "message": "This book's learning positions could not be migrated safely.",
        "item_id": item.item_id,
        "index_status": "migration_blocked",
        "error": str(detail.get("index_error") or ""),
    }


async def _completed_download_item_ids(db: AsyncSession, user_id: str) -> set[int]:
    result = await db.execute(
        select(DownloadRecord.item_db_id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(DownloadRecord.status == "completed")
    )
    return {int(value) for value in result.scalars().all() if value is not None}


async def _indexed_epub_items(
    db: AsyncSession, user_id: str
) -> list[tuple[SourceItem, ContentSource]]:
    completed_downloads = await _completed_download_item_ids(db, user_id)
    result = await db.execute(
        select(SourceItem, ContentSource)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )
    items: list[tuple[SourceItem, ContentSource]] = []
    for item, source in result.all():
        detail = _detail(item)
        if str(detail.get("source_format") or "").lower() == PLAIN_TEXT_SOURCE_FORMAT:
            continue
        is_local = source.source_id == BUILTIN_READING_SOURCE_ID
        if is_local:
            items.append((item, source))
        elif item.id in completed_downloads:
            items.append((item, source))
    return items


async def resolve_indexed_epub_artifact_key(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> str | None:
    """Resolve the database-owned active key after normal access filtering."""

    rows = await _indexed_epub_items(db, user_id)
    row = next(
        (
            candidate
            for candidate, _source in rows
            if _epub_item_matches(candidate, item_reference)
        ),
        None,
    )
    if row is None:
        return None
    artifact_key = row.active_epub_artifact_key
    if not isinstance(artifact_key, str):
        return None
    normalized = artifact_key.strip().lower()
    if len(normalized) != 64 or any(
        char not in "0123456789abcdef" for char in normalized
    ):
        return None
    return normalized


async def resolve_indexed_epub_migration_blocker(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> dict[str, Any] | None:
    """Return a terminal blocker only after the current migration policy failed."""

    rows = await _indexed_epub_items(db, user_id)
    item = next(
        (
            candidate
            for candidate, _source in rows
            if _epub_item_matches(candidate, item_reference)
        ),
        None,
    )
    return _current_epub_migration_blocker(item) if item is not None else None


async def resolve_indexed_epub_filename(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
    *,
    allow_too_many_units: bool = False,
) -> str | None:
    rows = await _indexed_epub_items(db, user_id)
    row = next(
        (
            (candidate, source)
            for candidate, source in rows
            if _epub_item_matches(candidate, item_reference)
        ),
        None,
    )
    if row is None:
        return None
    item, source = row
    if source.source_id == BUILTIN_READING_SOURCE_ID:
        detail = _detail(item)
        has_active_artifact = bool(item.active_epub_artifact_key)
        _raise_for_failed_local_book(
            detail,
            item,
            has_active_artifact=has_active_artifact,
        )
        index_status = detail.get("index_status")
        if index_status in READING_INDEX_PENDING_STATUSES and not has_active_artifact:
            return None
        if (
            index_status == "too_many_units"
            and not allow_too_many_units
            and not has_active_artifact
        ):
            return None
        if isinstance(detail.get("local_book_id"), str):
            from app.services.content.subscription.source_subscription_service import (
                materialize_local_book_epub,
            )

            try:
                return await materialize_local_book_epub(db, item, user_id=user_id)
            except ValueError as exc:
                raise HTTPException(
                    status_code=422,
                    detail={
                        "message": "Local book conversion failed",
                        "item_id": item.item_id,
                        "error": str(exc),
                    },
                ) from exc
        return None
    return _filename(item)


def _raise_for_failed_local_book(
    detail: dict[str, Any],
    item: SourceItem,
    *,
    has_active_artifact: bool = False,
) -> None:
    index_error = detail.get("index_error")
    if detail.get("index_status") == "failed" and not has_active_artifact:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "Local book conversion failed",
                "item_id": item.item_id,
                "error": index_error
                if isinstance(index_error, str)
                else "Local book couldn't be indexed.",
            },
        )


def _epub_item_matches(item: SourceItem, item_reference: str) -> bool:
    detail = _detail(item)
    candidates = {
        item.item_id,
        _filename(item),
        str(detail.get("indexed_epub_book_id") or ""),
        str(detail.get("book_id") or ""),
    }
    return item_reference in {candidate for candidate in candidates if candidate}


def _pdf_item_matches(item: SourceItem, item_reference: str) -> bool:
    detail = _detail(item)
    candidates = {
        item.item_id,
        _filename(item),
        str(detail.get("indexed_pdf_item_id") or ""),
        str(detail.get("book_id") or ""),
    }
    return item_reference in {candidate for candidate in candidates if candidate}


def _plain_text_item_matches(item: SourceItem, item_reference: str) -> bool:
    detail = _detail(item)
    candidates = {
        item.item_id,
        _filename(item),
        str(detail.get("filename") or ""),
        str(detail.get("text_hash") or ""),
    }
    return item_reference in {candidate for candidate in candidates if candidate}


async def _indexed_plain_text_items(
    db: AsyncSession, user_id: str
) -> list[tuple[SourceItem, ContentSource]]:
    result = await db.execute(
        select(SourceItem, ContentSource)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )
    items: list[tuple[SourceItem, ContentSource]] = []
    for item, source in result.all():
        detail = _detail(item)
        if str(
            detail.get("source_format") or ""
        ).lower() == PLAIN_TEXT_SOURCE_FORMAT and _owner_matches(detail, user_id):
            items.append((item, source))
    return items


async def _indexed_pdf_items(
    db: AsyncSession, user_id: str
) -> list[tuple[SourceItem, ContentSource]]:
    completed_downloads = await _completed_download_item_ids(db, user_id)
    result = await db.execute(
        select(SourceItem, ContentSource)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )
    items: list[tuple[SourceItem, ContentSource]] = []
    for item, source in result.all():
        detail = _detail(item)
        if str(detail.get("source_format") or "").lower() != "pdf":
            continue
        is_local = source.source_id == BUILTIN_READING_SOURCE_ID
        if is_local or item.id in completed_downloads:
            items.append((item, source))
    return items


async def list_indexed_pdf_catalog(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    rows = await _indexed_pdf_items(db, user_id)
    items: list[dict[str, Any]] = []
    for item, _source in rows:
        detail = _detail(item)
        if detail.get("index_status") in READING_INDEX_PENDING_STATUSES:
            continue
        items.append(
            {
                "id": item.item_id,
                "filename": _filename(item),
                "title": item.title,
                "cover_url": build_payload_cover_url(item),
                "thumbnail_url": None,
                "summary": item.summary,
                "size_bytes": item.size_bytes,
                "author": detail.get("author"),
                "lang": detail.get("lang"),
                "source_format": "pdf",
                "indexed_pdf_item_id": detail.get("indexed_pdf_item_id"),
                "index_status": detail.get("index_status"),
                "page_count": detail.get("page_count"),
            }
        )
    return items


async def list_indexed_plain_text_catalog(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    rows = await _indexed_plain_text_items(db, user_id)
    items: list[dict[str, Any]] = []
    for item, _source in rows:
        detail = _detail(item)
        items.append(
            {
                "id": item.item_id,
                "filename": detail.get("filename") or item.item_id,
                "title": item.title,
                "cover_url": None,
                "thumbnail_url": None,
                "summary": item.summary,
                "size_bytes": item.size_bytes,
                "author": detail.get("author"),
                "lang": detail.get("lang"),
                "source_type": PLAIN_TEXT_SOURCE_FORMAT,
                "source_format": PLAIN_TEXT_SOURCE_FORMAT,
                "index_status": detail.get("index_status") or "indexed",
                "source_id": f"{PLAIN_TEXT_SOURCE_FORMAT}:{item.item_id}:0",
            }
        )
    return items


async def resolve_indexed_pdf_filename(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> str | None:
    rows = await _indexed_pdf_items(db, user_id)
    row = next(
        (
            (candidate, source)
            for candidate, source in rows
            if _pdf_item_matches(candidate, item_reference)
        ),
        None,
    )
    if row is None:
        return None
    item, _source = row
    detail = _detail(item)
    if detail.get("index_status") in READING_INDEX_PENDING_STATUSES:
        return None
    return _filename(item)


async def list_indexed_epub_catalog(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    rows = await _indexed_epub_items(db, user_id)
    items: list[dict[str, Any]] = []
    cover_repaired = False
    for item, source in rows:
        detail = _detail(item)
        filename = _filename(item)
        cover, repaired = await ensure_shelf_cover_resource(item)
        cover_repaired = cover_repaired or repaired
        items.append(
            {
                "id": item.item_id,
                "filename": filename,
                "title": item.title,
                "cover_url": build_payload_cover_url(item),
                "thumbnail_url": cover.thumbnail_url if cover else None,
                "summary": item.summary,
                "size_bytes": item.size_bytes,
                "author": detail.get("author"),
                "lang": detail.get("lang"),
                "source_format": detail.get("source_format"),
                "indexed_epub_book_id": detail.get("indexed_epub_book_id"),
                "index_status": detail.get("index_status"),
                "epub_parse_quality_status": detail.get("epub_parse_quality_status"),
                "epub_parse_report": detail.get("epub_parse_report"),
            }
        )
    if cover_repaired:
        await db.commit()
    return items


def _unit_payload(unit: SourceItemUnit, *, lightweight: bool = False) -> dict[str, Any]:
    detail = dict(unit.detail_json) if isinstance(unit.detail_json, dict) else {}
    payload = {
        "index": unit.unit_index,
        "title": unit.title,
        "preview": unit.preview,
        "source_id": unit.source_id,
        "source_type": unit.source_type,
        "sentence_count": int(detail.get("sentence_count") or 0),
        "progress_total": unit.progress_total,
        "content_profile": unit.content_profile,
        "progress_unit": unit.progress_unit,
        "capabilities": dict(unit.capabilities_json or {}),
    }
    if not lightweight:
        for field in EPUB_UNIT_METADATA_FIELDS:
            if field in detail:
                payload[field] = detail.get(field)
    return payload


async def _epub_progress_by_source_id(
    db: AsyncSession,
    user_id: str,
    source_ids: list[str],
    source_type: str = "epub",
) -> dict[str, ContentProgress]:
    if not source_ids:
        return {}
    result = await db.execute(
        select(ContentProgress).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == source_type,
            ContentProgress.source_id.in_(source_ids),
        )
    )
    return {str(row.source_id): row for row in result.scalars().all()}


async def _attach_epub_unit_statuses(
    db: AsyncSession,
    user_id: str,
    units: list[dict[str, Any]],
    source_type: str = "epub",
) -> None:
    progress_by_source_id = await _epub_progress_by_source_id(
        db,
        user_id,
        [str(unit.get("source_id") or "") for unit in units if unit.get("source_id")],
        source_type=source_type,
    )
    for unit in units:
        progress_total = max(int(unit.get("progress_total") or 0), 0)
        content_progress = build_content_progress_payload(
            progress_by_source_id.get(str(unit.get("source_id") or "")),
            progress_total,
        )
        progress_current = int(content_progress["current_index"])
        if progress_total > 0 and progress_current >= progress_total:
            status = "completed"
        elif progress_current > 0:
            status = "in_progress"
        else:
            status = "not_started"
        unit["content_progress"] = content_progress
        unit["status"] = status


def _normalize_pagination(
    limit: int | None,
    offset: int | None,
) -> tuple[int | None, int]:
    safe_limit = None if limit is None else max(int(limit), 0)
    safe_offset = max(int(offset or 0), 0)
    return safe_limit, safe_offset


async def _active_units(
    db: AsyncSession,
    source_item_id: int,
    *,
    limit: int | None = None,
    offset: int = 0,
) -> tuple[list[SourceItemUnit], int, int | None, int]:
    safe_limit, safe_offset = _normalize_pagination(limit, offset)
    filters = (
        SourceItemUnit.source_item_id == source_item_id,
        SourceItemUnit.status == "active",
    )
    total_units = int(
        await db.scalar(select(func.count(SourceItemUnit.id)).where(*filters)) or 0
    )
    query = (
        select(SourceItemUnit)
        .where(*filters)
        .order_by(SourceItemUnit.unit_index.asc())
        .offset(safe_offset)
    )
    if safe_limit is not None:
        query = query.limit(safe_limit)
    units_result = await db.execute(query)
    return list(units_result.scalars().all()), total_units, safe_limit, safe_offset


async def list_indexed_units(
    db: AsyncSession,
    user_id: str,
    source_type: str,
    item_id: str,
    include_status: bool = False,
    limit: int | None = None,
    offset: int = 0,
    lightweight: bool = False,
) -> dict[str, Any]:
    source: ContentSource | None = None
    if source_type == "epub":
        rows = await _indexed_epub_items(db, user_id)
        row = next(
            (
                (candidate, source)
                for candidate, source in rows
                if _epub_item_matches(candidate, item_id)
            ),
            None,
        )
        item = row[0] if row is not None else None
        source = row[1] if row is not None else None
    elif source_type == "comic":
        result = await db.execute(
            select(SourceItem)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID)
            .where(SourceItem.item_id == item_id)
            .where(SourceItem.status == "active")
            .limit(1)
        )
        item = result.scalar_one_or_none()
    elif source_type == "pdf":
        rows = await _indexed_pdf_items(db, user_id)
        row = next(
            (
                (candidate, source)
                for candidate, source in rows
                if _pdf_item_matches(candidate, item_id)
            ),
            None,
        )
        item = row[0] if row is not None else None
        source = row[1] if row is not None else None
    elif source_type == PLAIN_TEXT_SOURCE_FORMAT:
        rows = await _indexed_plain_text_items(db, user_id)
        row = next(
            (
                (candidate, source)
                for candidate, source in rows
                if _plain_text_item_matches(candidate, item_id)
            ),
            None,
        )
        item = row[0] if row is not None else None
        source = row[1] if row is not None else None
    else:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    if item is None:
        raise HTTPException(status_code=404, detail="Indexed content item not found")

    if source_type == "epub" and source is not None:
        migration_blocker = _current_epub_migration_blocker(item)
        if migration_blocker is not None:
            raise HTTPException(status_code=422, detail=migration_blocker)
        if source.source_id == BUILTIN_READING_SOURCE_ID:
            detail = _detail(item)
            has_active_artifact = bool(item.active_epub_artifact_key)
            _raise_for_failed_local_book(
                detail,
                item,
                has_active_artifact=has_active_artifact,
            )
            if not has_active_artifact and detail.get("index_status") in {
                *READING_INDEX_PENDING_STATUSES,
                "too_many_units",
            }:
                raise HTTPException(
                    status_code=404,
                    detail="Indexed content units not ready",
                )
            filename = (
                detail.get("epub_filename") or detail.get("filename") or item.item_id
            )
            if (
                isinstance(filename, str)
                and filename.startswith("local-cache/")
                and not isinstance(detail.get("local_book_id"), str)
            ):
                raise HTTPException(
                    status_code=404,
                    detail="Indexed content units not ready",
                )

    if source_type == "pdf" and source is not None:
        detail = _detail(item)
        if detail.get("index_status") in READING_INDEX_PENDING_STATUSES:
            raise HTTPException(
                status_code=404,
                detail="Indexed content units not ready",
            )

    units, total_units, safe_limit, safe_offset = await _active_units(
        db,
        item.id,
        limit=limit,
        offset=offset,
    )
    if total_units <= 0:
        raise HTTPException(status_code=404, detail="Indexed content units not ready")
    unit_payloads = [_unit_payload(unit, lightweight=lightweight) for unit in units]
    if include_status and source_type in {"epub", PLAIN_TEXT_SOURCE_FORMAT}:
        await _attach_epub_unit_statuses(
            db,
            user_id,
            unit_payloads,
            source_type=source_type,
        )

    return {
        "source_type": source_type,
        "item_id": item.item_id,
        "title": item.title,
        "total_units": total_units,
        "offset": safe_offset,
        "limit": safe_limit,
        "has_more": safe_offset + len(units) < total_units,
        "toc": _detail(item).get("toc") or [],
        "units": unit_payloads,
    }


async def _comic_progress_by_source_id(
    db: AsyncSession, user_id: str
) -> dict[str, ContentProgress]:
    result = await db.execute(
        select(ContentProgress).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == "comic",
            ContentProgress.anchor_kind == "page",
        )
    )
    return {str(row.source_id): row for row in result.scalars().all()}


async def list_indexed_comic_catalog(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    progress_by_source_id = await _comic_progress_by_source_id(db, user_id)
    result = await db.execute(
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID)
        .where(SourceItem.status == "active")
        .order_by(SourceItem.title.asc(), SourceItem.id.asc())
    )
    items: list[dict[str, Any]] = []
    seen_source_ids: set[str] = set()
    for item in result.scalars().all():
        detail = _detail(item)
        metadata = (
            detail.get("metadata") if isinstance(detail.get("metadata"), dict) else {}
        )
        metadata = dict(metadata)
        page_count = int(detail.get("page_count") or 0)
        problem_reason = detail.get("problem_reason")
        if not isinstance(problem_reason, str):
            error = (
                metadata.get("error")
                if isinstance(metadata.get("error"), str)
                else None
            )
            problem_reason = normalize_comic_problem_reason(
                page_count=page_count,
                error=error,
            )
        if problem_reason:
            metadata["problem_reason"] = problem_reason
            metadata.setdefault("problem_label", _problem_label(problem_reason))
        source_id = f"comic:{item.item_id}:0"
        seen_source_ids.add(source_id)
        progress = progress_by_source_id.get(source_id)
        native_progress_label, progress_percent = _progress_info(
            progress=progress,
            page_count=page_count,
        )
        completed_at = getattr(progress, "completed_at", None) if progress else None
        items.append(
            {
                "id": item.item_id,
                "filename": detail.get("filename"),
                "title": item.title,
                "format": detail.get("format") or "comic",
                "page_count": page_count,
                "cover_asset_path": detail.get("cover_asset_path"),
                "thumbnail_url": item.cover_url,
                "source_id": source_id,
                "metadata": metadata,
                "progress": _progress_payload(progress),
                "card_state": _derive_card_state(
                    progress=progress,
                    page_count=page_count,
                    problem_reason=problem_reason,
                ),
                "last_read_at": progress.updated_at.isoformat() if progress else None,
                "is_completed": bool(getattr(progress, "is_completed", False))
                if progress
                else False,
                "completed_at": completed_at.isoformat() if completed_at else None,
                "native_progress_label": native_progress_label,
                "progress_percent": progress_percent,
            }
        )

    for source_id, progress in progress_by_source_id.items():
        if source_id in seen_source_ids:
            continue
        parsed = parse_source_id(source_id)
        if not parsed or parsed.source_type != "comic":
            continue
        problem_reason = "missing_file"
        updated_at = progress.updated_at.isoformat() if progress.updated_at else None
        completed_at = getattr(progress, "completed_at", None)
        items.append(
            {
                "id": parsed.item_id,
                "filename": None,
                "title": "Missing comic",
                "format": "comic",
                "page_count": 0,
                "cover_asset_path": None,
                "thumbnail_url": None,
                "source_id": source_id,
                "metadata": {
                    "error": "Missing file",
                    "problem_reason": problem_reason,
                    "problem_label": _problem_label(problem_reason),
                },
                "progress": _progress_payload(progress),
                "card_state": "unreadable",
                "last_read_at": updated_at,
                "is_completed": bool(getattr(progress, "is_completed", False)),
                "completed_at": completed_at.isoformat() if completed_at else None,
                "native_progress_label": None,
                "progress_percent": None,
            }
        )

    return sorted(items, key=_sort_key)
