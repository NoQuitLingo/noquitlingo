from dataclasses import dataclass
from datetime import date
import json
from typing import Literal

from fastapi import HTTPException
from sqlalchemy import case, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.core.db import AsyncSessionFactory, open_async_session
from app.core.datetime_utils import utc_now
from app.db.upsert import (
    insert_for_session,
    on_conflict_do_nothing_for_session,
    on_conflict_do_update_for_session,
    with_for_update_if_supported,
)
from app.models.content.content_schemas import ContentAnchor, SourceType
from app.models.orm import (
    ContentActivityDaily,
    ContentProgress,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.subscription import source_subscription_service
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_item_content_options,
)
from app.services.content.core.source_item_reads import (
    SourceItemSummary,
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.content.core.source_unit_reads import (
    SourceUnitSummary,
    source_unit_summary_columns,
    source_unit_summary_from_row,
)
from app.services.content.core.library_entries import (
    accessible_indexed_item_clause,
    active_library_entry_clause,
)
from app.services.core.cache_service import cache_service
from app.services.content.reading.epub_unit_migration import (
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    resolve_epub_unit_alias,
)
from app.services.content.reading.instance_library_access import (
    is_instance_library_reading_book,
)
from app.services.core.source_id import (
    EPUB_UNIT_MODEL_VERSION,
    parse_source_id,
)
from app.services.learning.progress_cursor_service import (
    build_sentence_progress_locator,
    upsert_progress_cursor,
)


SUPPORTED_PROGRESS_SOURCE_TYPES = {"epub", "comic", "pdf", "plain_text"}
YOUTUBE_ACTIVITY_SOURCE_TYPE = "youtube"
YOUTUBE_ACTIVITY_SOURCE_ID = "youtube"
YOUTUBE_ACTIVITY_MODE = "youtube"
SUPPORTED_ACTIVITY_SOURCE_TYPES = {
    *SUPPORTED_PROGRESS_SOURCE_TYPES,
    YOUTUBE_ACTIVITY_SOURCE_TYPE,
}
SUPPORTED_ACTIVITY_MODES = {
    "reading",
    "sentence_study",
    YOUTUBE_ACTIVITY_MODE,
}
MAX_ACTIVITY_DELTA_SECONDS = 300
MAX_READING_WORDS_PER_SECOND = 8
READING_INDEX_PENDING_STATUSES = {"discovered", "queued", "indexing"}


@dataclass(frozen=True)
class ContentUnitProgressMetadata:
    canonical_source_id: str
    progress_unit: str
    total: int
    title: str | None = None
    canonical_anchor_index: int | None = None
    locator_context: dict[str, object] | None = None
    unit_id: int | None = None


@dataclass(frozen=True)
class _OversizedEpubIdentity:
    item_db_id: int
    item_id: str
    filename: str
    chapter_index: int
    detail: str
    checksum: str | None
    size_bytes: int | None
    title: str


@dataclass(frozen=True)
class PreparedEpubProgressMetadata:
    """Plain file-work result; the consuming transaction must recheck identity."""

    identity: _OversizedEpubIdentity
    metadata: ContentUnitProgressMetadata | None
    requested_item_reference: str


IndexedUnitStatus = Literal["found", "not_found", "inaccessible", "unit_missing"]


def expected_anchor_kind(progress_unit: str) -> str:
    if progress_unit == "page":
        return "page"
    if progress_unit == "sentence":
        return "sentence"
    raise HTTPException(
        status_code=400,
        detail=f"Unsupported progress_unit: {progress_unit}",
    )


def validate_anchor_for_unit(
    *,
    anchor_kind: str,
    anchor_index: int,
    expected_progress_unit: str,
    total: int,
) -> None:
    expected_kind = expected_anchor_kind(expected_progress_unit)
    if anchor_kind != expected_kind:
        raise HTTPException(
            status_code=400,
            detail="Anchor kind does not match content unit",
        )
    if total <= 0:
        raise HTTPException(
            status_code=400,
            detail="Content unit has no progress units",
        )
    if anchor_index < 0 or anchor_index >= total:
        raise HTTPException(status_code=400, detail="Anchor index out of range")


def calculate_reading_word_delta(
    *,
    word_count: int,
    progress_total: int,
    anchor_index: int,
    previous_counted_total: int,
    active_seconds_delta: int,
    previous_counted_anchor_index: int | None = None,
) -> int:
    if word_count <= 0 or progress_total <= 0 or anchor_index < 0:
        return 0
    if (
        previous_counted_anchor_index is not None
        and anchor_index <= previous_counted_anchor_index
    ):
        return 0
    progress_current = min(anchor_index + 1, progress_total)
    estimated_total = round((word_count * progress_current) / progress_total)
    progress_delta = max(0, estimated_total - max(0, previous_counted_total))
    time_cap = max(0, active_seconds_delta) * MAX_READING_WORDS_PER_SECOND
    return max(0, min(progress_delta, time_cap))


def _validate_source_type(source_type: str) -> None:
    if source_type not in SUPPORTED_PROGRESS_SOURCE_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported progress source_type: {source_type}",
        )


def _validate_activity_source_type(source_type: str) -> None:
    if source_type not in SUPPORTED_ACTIVITY_SOURCE_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported activity source_type: {source_type}",
        )


async def get_content_progress(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    document_revision: str | None = None,
) -> ContentProgress | None:
    _validate_source_type(source_type)
    stmt = select(ContentProgress).where(
        ContentProgress.user_id == user_id,
        ContentProgress.source_type == source_type,
        ContentProgress.source_id == source_id,
    )
    if (
        source_type in {SourceType.PDF.value, SourceType.COMIC.value}
        and document_revision is not None
    ):
        stmt = stmt.where(ContentProgress.document_revision == document_revision)
    result = await db.execute(stmt)
    return result.scalar_one_or_none()


def _detail_dict(item: SourceItem) -> dict:
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    return dict(detail)


def _indexed_epub_filename(item: SourceItem) -> str:
    detail = _detail_dict(item)
    for key in ("epub_filename", "filename"):
        value = detail.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return item.item_id


def _indexed_epub_item_classified(
    item: SourceItemSummary, source_id: str, source_type: str
) -> bool:
    # The stored catalog preserves JSON types as well as the classification
    # values. Generated text alone would admit malformed numeric identities.
    detail = item.catalog_metadata
    local_book_id = detail.get("local_book_id")
    source_format = detail.get("source_format")
    return bool(
        source_id == source_subscription_service.BUILTIN_READING_SOURCE_ID
        and source_type == "reading"
        and item.item_type == "book"
        and isinstance(local_book_id, str)
        and local_book_id.strip()
        and isinstance(source_format, str)
        and source_format.strip()
        and source_format.strip().lower() != "plain_text"
    )


def indexed_epub_item_ready(
    item: SourceItemSummary, source_id: str, source_type: str
) -> bool:
    """Readiness classification only; callers must apply SQL entry admission."""
    return _indexed_epub_item_classified(item, source_id, source_type) and (
        item.catalog_metadata.get("index_status")
        not in {*READING_INDEX_PENDING_STATUSES, "failed", "too_many_units"}
    )


def _unit_locator_context(
    unit: SourceUnitSummary,
    anchor_index: int | None = None,
) -> dict[str, object] | None:
    detail = unit.locator_fields
    context = {
        field: detail[field]
        for field in (
            "document_path",
            "href",
            "toc_href",
            "start_fragment",
            "end_fragment",
        )
        if detail.get(field) not in (None, "")
    }
    try:
        context["physical_sentence_start"] = int(detail.get("physical_sentence_start"))
    except (TypeError, ValueError):
        pass

    spans = detail.get("document_spans")
    if anchor_index is not None and isinstance(spans, list):
        for span in spans:
            if not isinstance(span, dict):
                continue
            try:
                logical_start = int(span["logical_start"])
                logical_end = int(span["logical_end"])
                physical_start = int(span.get("physical_start") or 0)
            except (KeyError, TypeError, ValueError):
                continue
            if not logical_start <= anchor_index < logical_end:
                continue
            document_path = span.get("document_path")
            if document_path not in (None, ""):
                context["document_path"] = document_path
                context["href"] = document_path
            context["physical_sentence_start"] = physical_start - logical_start
            break
    return context or None


def _metadata_from_unit(
    unit: SourceUnitSummary,
    *,
    canonical_anchor_index: int | None = None,
) -> ContentUnitProgressMetadata:
    return ContentUnitProgressMetadata(
        canonical_source_id=unit.source_id,
        progress_unit=unit.progress_unit,
        total=int(unit.progress_total or 0),
        title=unit.title,
        canonical_anchor_index=canonical_anchor_index,
        locator_context=_unit_locator_context(unit, canonical_anchor_index),
        unit_id=getattr(unit, "id", None),
    )


async def _find_indexed_epub_item_rows(
    db: AsyncSession,
    *,
    user_id: str,
    item_reference: str,
) -> list[tuple[SourceItemSummary, str, str]]:
    detail = SourceItem.catalog_metadata_json
    result = await db.execute(
        select(
            *source_item_summary_columns(),
            ContentSource.source_id.label("content_source_id"),
            ContentSource.source_type.label("content_source_type"),
        )
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(
            or_(
                SourceItem.item_id == item_reference,
                *(
                    detail[key].as_string() == item_reference
                    for key in (
                        "local_book_id",
                        "indexed_epub_book_id",
                        "book_id",
                        "epub_filename",
                        "filename",
                    )
                ),
            )
        )
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
    )
    return [
        (
            source_item_summary_from_row(row),
            row["content_source_id"],
            row["content_source_type"],
        )
        for row in result.mappings()
    ]


async def _resolve_indexed_epub_unit(
    db: AsyncSession,
    *,
    user_id: str,
    item_reference: str,
    requested_source_id: str,
    anchor_index: int | None,
) -> tuple[IndexedUnitStatus, SourceUnitSummary | None, int | None]:
    # Canonical means the exact admitted active row, not a syntactic version
    # marker. Only unresolved identities need the persisted reindex mapping.
    exact_rows = (
        (
            await db.execute(
                select(
                    *source_unit_summary_columns(include_locator=True),
                    *source_item_summary_columns(),
                    ContentSource.source_id.label("content_source_id"),
                    ContentSource.source_type.label("content_source_type"),
                )
                .select_from(SourceItemUnit)
                .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
                .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                .where(SourceItemUnit.source_id == requested_source_id)
                .where(SourceItemUnit.source_type == SourceType.EPUB.value)
                .where(SourceItemUnit.status == "active")
                .where(accessible_indexed_item_clause(user_id))
                .where(ContentSource.source_type == "reading")
                .where(ContentSource.status == "active")
                .where(SourceItem.item_type == "book")
                .where(SourceItem.status == "active")
                .limit(2)
            )
        )
        .mappings()
        .all()
    )
    if len(exact_rows) == 1:
        row = exact_rows[0]
        if indexed_epub_item_ready(
            source_item_summary_from_row(row),
            row["content_source_id"],
            row["content_source_type"],
        ):
            return "found", source_unit_summary_from_row(row), anchor_index

    item_rows = await _find_indexed_epub_item_rows(
        db,
        user_id=user_id,
        item_reference=item_reference,
    )
    if not item_rows:
        return "not_found", None, None

    saw_accessible_item = False
    for item, source_id, source_type in item_rows:
        if not indexed_epub_item_ready(item, source_id, source_type):
            continue
        saw_accessible_item = True
        unit_statement = (
            select(*source_unit_summary_columns(include_locator=True))
            .where(SourceItemUnit.source_item_id == item.id)
            .where(SourceItemUnit.source_type == SourceType.EPUB.value)
            .where(SourceItemUnit.status == "active")
            .limit(1)
        )
        unit_row = (
            (
                await db.execute(
                    unit_statement.where(
                        SourceItemUnit.source_id == requested_source_id
                    )
                )
            )
            .mappings()
            .first()
        )
        if unit_row is not None:
            return "found", source_unit_summary_from_row(unit_row), anchor_index

        # Cold, actual mapping-content read. Current reindexing persists these
        # graphs to preserve pending positions across split/merged units; never
        # replace the graph's correspondence with an ordinal guess.
        aliases = await db.scalar(
            select(SourceItem.detail_json[EPUB_UNIT_ALIAS_DETAIL_KEY]).where(
                SourceItem.id == item.id
            )
        )
        resolved_alias = resolve_epub_unit_alias(
            aliases,
            requested_source_id,
            anchor_index,
            strict_anchor=anchor_index is not None,
        )
        if resolved_alias is not None:
            unit_row = (
                (
                    await db.execute(
                        unit_statement.where(
                            SourceItemUnit.source_id == resolved_alias.source_id
                        )
                    )
                )
                .mappings()
                .first()
            )
            if unit_row is not None:
                return (
                    "found",
                    source_unit_summary_from_row(unit_row),
                    resolved_alias.anchor_index,
                )

    return (
        "unit_missing" if saw_accessible_item else "inaccessible",
        None,
        None,
    )


async def _resolve_oversized_epub_identity(
    db: AsyncSession,
    *,
    user_id: str,
    item_reference: str,
    chapter_index: int,
) -> _OversizedEpubIdentity | None:
    item_rows = await _find_indexed_epub_item_rows(
        db, user_id=user_id, item_reference=item_reference
    )
    return await _oversized_epub_identity_from_rows(db, item_rows, chapter_index)


async def _oversized_epub_identity_from_rows(
    db: AsyncSession,
    item_rows: list[tuple[SourceItemSummary, str, str]],
    chapter_index: int,
) -> _OversizedEpubIdentity | None:
    for summary, source_id, source_type in item_rows:
        if (
            _indexed_epub_item_classified(summary, source_id, source_type)
            and summary.catalog_metadata.get("index_status") == "too_many_units"
        ):
            # Exceptional conversion/file preparation binds the complete immutable
            # item metadata snapshot, unlike indexed progress and card reads.
            item = await get_source_item_content(db, summary.id)
            if item is None:
                continue
            return _OversizedEpubIdentity(
                item_db_id=item.id,
                item_id=item.item_id,
                filename=_indexed_epub_filename(item),
                chapter_index=chapter_index,
                detail=json.dumps(_detail_dict(item), sort_keys=True),
                checksum=item.checksum,
                size_bytes=item.size_bytes,
                title=item.title,
            )
    return None


async def prepare_epub_progress_metadata(
    session_factory: AsyncSessionFactory,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
) -> PreparedEpubProgressMetadata | None:
    """Perform exceptional EPUB file work before a request starts its transaction."""
    if source_type != SourceType.EPUB.value:
        return None
    parsed = parse_source_id(source_id)
    if (
        parsed is None
        or parsed.source_type != SourceType.EPUB.value
        or int(parsed.unit_model_version or 1) != EPUB_UNIT_MODEL_VERSION
    ):
        return None
    async with open_async_session(session_factory) as db:
        item_rows = await _find_indexed_epub_item_rows(
            db, user_id=user_id, item_reference=parsed.item_id
        )
        identity = await _oversized_epub_identity_from_rows(
            db, item_rows, parsed.unit_index
        )
        del item_rows
    # Missing or unadmitted identities never trigger a provider/library scan.
    # Verified intake/indexing must persist byte-ID aliases before exposing them.
    if identity is None:
        return None
    metadata = await run_in_threadpool(_parse_oversized_epub_metadata, identity)
    expected_book_id = json.loads(identity.detail).get("indexed_epub_book_id")
    if expected_book_id and metadata is not None:
        canonical = parse_source_id(metadata.canonical_source_id)
        if canonical is None or canonical.item_id != expected_book_id:
            raise HTTPException(
                status_code=409, detail="EPUB changed; retry the request"
            )
    return PreparedEpubProgressMetadata(
        identity=identity, metadata=metadata, requested_item_reference=parsed.item_id
    )


def _parse_oversized_epub_metadata(
    identity: _OversizedEpubIdentity,
) -> ContentUnitProgressMetadata | None:

    from app.services.content.core import content_catalog_service
    from app.services.content_providers.epub_provider import EpubProvider

    provider = EpubProvider()
    filename, chapter_index = identity.filename, identity.chapter_index
    # Materialization may copy/convert a source or regenerate an evicted cache.
    # Use only copied metadata here, never the DB-accepting materialization helper.
    detail = json.loads(identity.detail)
    try:
        record = source_subscription_service.local_book_record_from_metadata(
            detail=detail, title=identity.title, size_bytes=identity.size_bytes
        )
        filename = source_subscription_service.ensure_local_book_epub(
            record,
            converted_epub_dir=source_subscription_service.content_paths.converted_epub_cache,
            converter_binary=source_subscription_service.settings.EBOOK_CONVERT_BINARY,
            timeout_seconds=source_subscription_service.settings.EBOOK_CONVERT_TIMEOUT_SECONDS,
        )
    except (ValueError, source_subscription_service.BookConversionError):
        return None
    if filename != identity.filename:
        raise HTTPException(status_code=409, detail="EPUB changed; retry the request")
    source_item_id = provider.get_book_id(filename) or filename
    articles = provider.get_articles(filename)
    if source_item_id != (provider.get_book_id(filename) or filename):
        raise HTTPException(status_code=409, detail="EPUB changed; retry the request")
    if chapter_index < 0 or chapter_index >= len(articles):
        return None
    article = articles[chapter_index]
    if article.get("is_toc"):
        return None

    sentence_count = provider.get_block_sentence_count(article)
    content_profile = content_catalog_service.get_article_content_profile(
        article,
        sentence_count,
    )
    progress_unit = content_catalog_service.normalize_article_progress_unit(
        article,
        content_profile,
    )
    if not content_catalog_service.should_include_article_unit(
        sentence_count,
        content_profile,
    ):
        return None
    progress_total = content_catalog_service.get_article_progress_total(
        article,
        sentence_count,
        progress_unit,
    )
    canonical_source_id = content_catalog_service.build_epub_source_id(
        source_item_id,
        chapter_index,
        article,
    )
    return ContentUnitProgressMetadata(
        canonical_source_id=canonical_source_id,
        progress_unit=progress_unit,
        total=progress_total,
        title=article.get("title"),
    )


async def _resolve_too_large_local_epub_provider_unit_metadata(
    db: AsyncSession,
    *,
    user_id: str,
    item_reference: str,
    chapter_index: int,
    prepared_epub: PreparedEpubProgressMetadata | None,
) -> ContentUnitProgressMetadata | None:
    if prepared_epub is not None:
        if (
            prepared_epub.requested_item_reference != item_reference
            or prepared_epub.identity.chapter_index != chapter_index
        ):
            raise HTTPException(
                status_code=409, detail="EPUB changed; retry the request"
            )
        # Revalidate the same admitted item and source identity after file work.
        item_reference = prepared_epub.identity.filename
    identity = await _resolve_oversized_epub_identity(
        db,
        user_id=user_id,
        item_reference=item_reference,
        chapter_index=chapter_index,
    )
    if identity is None:
        return None
    if prepared_epub is None or prepared_epub.identity != identity:
        raise HTTPException(status_code=409, detail="EPUB changed; retry the request")
    # Keep publication serialized with an index replacement on PostgreSQL too.
    # The provider phase above never held this lock or a live ORM object.
    stmt = (
        select(SourceItem, ContentSource)
        .options(source_item_content_options())
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItem.id == identity.item_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .execution_options(populate_existing=True)
    )
    row = (
        await db.execute(with_for_update_if_supported(stmt, db, of=SourceItem))
    ).first()
    # Re-read membership under the item lock after any PostgreSQL lock wait.
    still_admitted = row is not None and await db.scalar(
        select(active_library_entry_clause(user_id, item_id=identity.item_db_id))
    )
    if (
        not still_admitted
        or row.SourceItem.status != "active"
        or row.ContentSource.status != "active"
        or not is_instance_library_reading_book(row.ContentSource, row.SourceItem)
    ):
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")
    if (
        json.dumps(_detail_dict(row.SourceItem), sort_keys=True) != identity.detail
        or row.SourceItem.checksum != identity.checksum
        or row.SourceItem.size_bytes != identity.size_bytes
        or row.SourceItem.item_id != identity.item_id
        or row.SourceItem.title != identity.title
    ):
        raise HTTPException(status_code=409, detail="EPUB changed; retry the request")
    return prepared_epub.metadata


async def resolve_content_unit_progress_metadata(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    anchor_index: int | None = None,
    indexed_only: bool = False,
    prepared_epub: PreparedEpubProgressMetadata | None = None,
) -> ContentUnitProgressMetadata:
    if source_type == SourceType.COMIC.value:
        return await _resolve_comic_unit_progress_metadata(
            db=db,
            user_id=user_id,
            source_id=source_id,
        )
    if source_type == SourceType.PDF.value:
        return await _resolve_pdf_unit_progress_metadata(
            db=db,
            user_id=user_id,
            source_id=source_id,
        )
    if source_type == SourceType.PLAIN_TEXT.value:
        return await _resolve_plain_text_unit_progress_metadata(
            db=db,
            user_id=user_id,
            source_id=source_id,
        )
    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported progress source_type: {source_type}",
        )

    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != SourceType.EPUB.value:
        raise HTTPException(status_code=400, detail="Invalid EPUB source_id")
    item_id, chapter_index = parsed.item_id, parsed.unit_index
    requested_unit_model_version = int(parsed.unit_model_version or 1)

    status, unit, canonical_anchor_index = await _resolve_indexed_epub_unit(
        db,
        user_id=user_id,
        item_reference=item_id,
        requested_source_id=source_id,
        anchor_index=anchor_index,
    )
    allow_provider_fallback = (
        not indexed_only and requested_unit_model_version == EPUB_UNIT_MODEL_VERSION
    )
    if status in {"not_found", "inaccessible"}:
        if allow_provider_fallback:
            fallback_metadata = (
                await _resolve_too_large_local_epub_provider_unit_metadata(
                    db,
                    user_id=user_id,
                    item_reference=item_id,
                    chapter_index=chapter_index,
                    prepared_epub=prepared_epub,
                )
            )
            if fallback_metadata is not None:
                return fallback_metadata
        raise HTTPException(
            status_code=404,
            detail="EPUB not found or not accessible",
        )
    if unit is None:
        fallback_metadata = None
        if allow_provider_fallback:
            fallback_metadata = (
                await _resolve_too_large_local_epub_provider_unit_metadata(
                    db,
                    user_id=user_id,
                    item_reference=item_id,
                    chapter_index=chapter_index,
                    prepared_epub=prepared_epub,
                )
            )
        if fallback_metadata is not None:
            return fallback_metadata
        raise HTTPException(status_code=404, detail="Indexed EPUB unit not ready")
    return _metadata_from_unit(
        unit,
        canonical_anchor_index=canonical_anchor_index,
    )


async def _resolve_comic_unit_progress_metadata(
    *,
    db: AsyncSession,
    user_id: str,
    source_id: str,
) -> ContentUnitProgressMetadata:
    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != SourceType.COMIC.value:
        raise HTTPException(status_code=400, detail="Invalid comic source_id")
    result = await db.execute(
        select(*source_unit_summary_columns(include_locator=True))
        .select_from(SourceItemUnit)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            ContentSource.source_id
            == source_subscription_service.BUILTIN_VISUAL_READING_SOURCE_ID
        )
        .where(ContentSource.status == "active")
        .where(SourceItem.item_id == parsed.item_id)
        .where(SourceItem.status == "active")
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItemUnit.source_type == SourceType.COMIC.value)
        .where(SourceItemUnit.source_id == source_id)
        .where(SourceItemUnit.unit_index == parsed.unit_index)
        .where(SourceItemUnit.status == "active")
        .limit(1)
    )
    row = result.mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="Indexed comic unit not ready")
    unit = source_unit_summary_from_row(row)
    return _metadata_from_unit(unit)


async def _resolve_pdf_unit_progress_metadata(
    *,
    db: AsyncSession,
    user_id: str,
    source_id: str,
) -> ContentUnitProgressMetadata:
    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != SourceType.PDF.value:
        raise HTTPException(status_code=400, detail="Invalid PDF source_id")
    result = await db.execute(
        select(*source_unit_summary_columns(include_locator=True))
        .select_from(SourceItemUnit)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.item_id == parsed.item_id)
        .where(SourceItem.status == "active")
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItemUnit.source_type == SourceType.PDF.value)
        .where(SourceItemUnit.source_id == source_id)
        .where(SourceItemUnit.unit_index == parsed.unit_index)
        .where(SourceItemUnit.status == "active")
        .limit(1)
    )
    row = result.mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="Indexed PDF unit not ready")
    unit = source_unit_summary_from_row(row)
    return _metadata_from_unit(unit)


async def _resolve_plain_text_unit_progress_metadata(
    *,
    db: AsyncSession,
    user_id: str,
    source_id: str,
) -> ContentUnitProgressMetadata:
    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != SourceType.PLAIN_TEXT.value:
        raise HTTPException(status_code=400, detail="Invalid plain_text source_id")
    result = await db.execute(
        select(*source_unit_summary_columns(include_locator=True))
        .select_from(SourceItemUnit)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            ContentSource.source_id
            == source_subscription_service.BUILTIN_READING_SOURCE_ID
        )
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.item_id == parsed.item_id)
        .where(SourceItem.status == "active")
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItemUnit.source_type == SourceType.PLAIN_TEXT.value)
        .where(SourceItemUnit.source_id == source_id)
        .where(SourceItemUnit.unit_index == parsed.unit_index)
        .where(SourceItemUnit.status == "active")
        .limit(1)
    )
    row = result.mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="Plain text unit not found")
    unit = source_unit_summary_from_row(row)
    return _metadata_from_unit(unit)


async def _sync_sentence_progress_cursor(
    db: AsyncSession,
    *,
    user_id: str,
    progress: ContentProgress,
    metadata: ContentUnitProgressMetadata,
    keep_max_position: bool = False,
) -> bool:
    if (
        progress.source_type not in {SourceType.EPUB.value, SourceType.PLAIN_TEXT.value}
        or progress.anchor_kind != "sentence"
    ):
        return False

    progress_index = max(int(progress.anchor_index or 0), 0)
    locator_context = dict(metadata.locator_context or {})
    try:
        locator_context["physical_sentence_index"] = (
            int(locator_context["physical_sentence_start"]) + progress_index
        )
    except (KeyError, TypeError, ValueError):
        pass
    await upsert_progress_cursor(
        db,
        user_id=user_id,
        source_type=progress.source_type,
        content_id=progress.source_id,
        track_index=0,
        position_seconds=float(progress_index + 1),
        duration_seconds=float(metadata.total),
        is_finished=bool(getattr(progress, "is_completed", False))
        or progress_index + 1 >= metadata.total,
        last_mode="reading",
        locator=build_sentence_progress_locator(
            progress.source_id,
            progress_index,
            metadata.total,
            locator_context=locator_context,
        ),
        keep_max_position=keep_max_position,
        preserve_finished=not keep_max_position,
    )
    return True


async def save_content_progress(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    anchor: ContentAnchor,
    document_revision: str | None = None,
    prepared_epub: PreparedEpubProgressMetadata | None = None,
    page_completed: bool = False,
    commit: bool = True,
) -> ContentProgress:
    _validate_source_type(source_type)
    metadata = await resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        anchor_index=anchor.index,
        **({"prepared_epub": prepared_epub} if prepared_epub is not None else {}),
    )
    canonical_anchor_index = (
        metadata.canonical_anchor_index
        if metadata.canonical_anchor_index is not None
        else anchor.index
    )
    validate_anchor_for_unit(
        anchor_kind=anchor.kind,
        anchor_index=canonical_anchor_index,
        expected_progress_unit=metadata.progress_unit,
        total=metadata.total,
    )
    now = utc_now()
    is_page_completion_source = source_type in {
        SourceType.COMIC.value,
        SourceType.PDF.value,
    }
    is_completed = is_page_completion_source and (
        page_completed or anchor.index + 1 >= metadata.total
    )
    stmt = insert_for_session(db, ContentProgress).values(
        user_id=user_id,
        source_type=source_type,
        source_id=metadata.canonical_source_id,
        document_revision=document_revision,
        anchor_kind=anchor.kind,
        anchor_index=canonical_anchor_index,
        is_completed=is_completed,
        completed_at=now if is_completed else None,
        created_at=now,
        last_activity_at=now,
        updated_at=now,
    )
    update_values = {
        "anchor_kind": anchor.kind,
        "anchor_index": canonical_anchor_index,
        "last_activity_at": now,
        "updated_at": now,
    }
    if source_type == SourceType.PDF.value or (
        source_type == SourceType.COMIC.value and document_revision is not None
    ):
        same_revision = (
            ContentProgress.document_revision == stmt.excluded.document_revision
        )
        stmt = on_conflict_do_update_for_session(
            stmt,
            db,
            constraint="uq_content_progress_user_source",
            index_elements=["user_id", "source_type", "source_id"],
            set_={
                **update_values,
                "document_revision": stmt.excluded.document_revision,
                "word_counted_anchor_index": case(
                    (same_revision, ContentProgress.word_counted_anchor_index),
                    else_=None,
                ),
                "word_counted_total": case(
                    (same_revision, ContentProgress.word_counted_total),
                    else_=0,
                ),
                "is_completed": case(
                    (
                        same_revision,
                        ContentProgress.is_completed | stmt.excluded.is_completed,
                    ),
                    else_=stmt.excluded.is_completed,
                ),
                "completed_at": case(
                    (
                        same_revision,
                        func.coalesce(
                            ContentProgress.completed_at,
                            stmt.excluded.completed_at,
                        ),
                    ),
                    else_=stmt.excluded.completed_at,
                ),
            },
        ).returning(ContentProgress)
    elif is_page_completion_source:
        stmt = on_conflict_do_update_for_session(
            stmt,
            db,
            constraint="uq_content_progress_user_source",
            index_elements=["user_id", "source_type", "source_id"],
            set_={
                **update_values,
                "is_completed": ContentProgress.is_completed
                | stmt.excluded.is_completed,
                "completed_at": func.coalesce(
                    ContentProgress.completed_at,
                    stmt.excluded.completed_at,
                ),
            },
        ).returning(ContentProgress)
    else:
        stmt = on_conflict_do_update_for_session(
            stmt,
            db,
            constraint="uq_content_progress_user_source",
            index_elements=["user_id", "source_type", "source_id"],
            set_=update_values,
        ).returning(ContentProgress)
    result = await db.execute(stmt.execution_options(populate_existing=True))
    progress = result.scalar_one_or_none()
    if progress is None:
        if commit:
            await db.commit()
        existing = await get_content_progress(
            db,
            user_id=user_id,
            source_type=source_type,
            source_id=metadata.canonical_source_id,
            document_revision=document_revision,
        )
        if existing is None:
            raise HTTPException(status_code=500, detail="Content progress write failed")
        if (
            await _sync_sentence_progress_cursor(
                db,
                user_id=user_id,
                progress=existing,
                metadata=metadata,
            )
            and commit
        ):
            await db.commit()
            await cache_service.bump_version("content", user_id)
        return existing
    await _sync_sentence_progress_cursor(
        db,
        user_id=user_id,
        progress=progress,
        metadata=metadata,
    )
    if commit:
        await db.commit()
        await cache_service.bump_version("content", user_id)
    return progress


def _validate_activity_delta(active_seconds_delta: int) -> None:
    if active_seconds_delta <= 0 or active_seconds_delta > MAX_ACTIVITY_DELTA_SECONDS:
        raise HTTPException(status_code=400, detail="Invalid active seconds delta")


def _validate_activity_mode(mode: str) -> None:
    if mode not in SUPPORTED_ACTIVITY_MODES:
        raise HTTPException(
            status_code=400, detail=f"Unsupported activity mode: {mode}"
        )


def _validate_activity_mode_for_source(source_type: str, mode: str) -> None:
    _validate_activity_mode(mode)
    if source_type == YOUTUBE_ACTIVITY_SOURCE_TYPE:
        if mode != YOUTUBE_ACTIVITY_MODE:
            raise HTTPException(
                status_code=400,
                detail="YouTube activity supports youtube mode only",
            )
        return
    if mode == YOUTUBE_ACTIVITY_MODE:
        raise HTTPException(
            status_code=400,
            detail="YouTube mode requires youtube source_type",
        )
    if source_type == SourceType.PDF.value and mode != "reading":
        raise HTTPException(
            status_code=400,
            detail="PDF activity supports reading mode only; Sentence Study is not supported",
        )


def _validate_youtube_activity_identity(
    *,
    source_type: str,
    source_id: str,
    anchor: ContentAnchor | None,
) -> None:
    if source_type != YOUTUBE_ACTIVITY_SOURCE_TYPE:
        return
    if source_id != YOUTUBE_ACTIVITY_SOURCE_ID:
        raise HTTPException(
            status_code=400,
            detail="YouTube activity requires the fixed youtube source_id",
        )
    if anchor is not None:
        raise HTTPException(
            status_code=400,
            detail="YouTube activity does not accept an anchor",
        )


async def record_content_activity(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    mode: str,
    local_date: date,
    active_seconds_delta: int,
    anchor: ContentAnchor | None = None,
    prepared_epub: PreparedEpubProgressMetadata | None = None,
    update_resume: bool = True,
    prepared_reading_metadata: ContentUnitProgressMetadata | None = None,
    commit: bool = True,
) -> ContentActivityDaily:
    _validate_activity_source_type(source_type)
    _validate_activity_mode_for_source(source_type, mode)
    _validate_activity_delta(active_seconds_delta)
    _validate_youtube_activity_identity(
        source_type=source_type,
        source_id=source_id,
        anchor=anchor,
    )
    recorded_source_id = source_id
    metadata: ContentUnitProgressMetadata | None = None
    canonical_anchor_index: int | None = None
    if source_type != YOUTUBE_ACTIVITY_SOURCE_TYPE:
        metadata = (
            prepared_reading_metadata
            or await resolve_content_unit_progress_metadata(
                db,
                user_id=user_id,
                source_type=source_type,
                source_id=source_id,
                anchor_index=anchor.index if anchor is not None else None,
                **(
                    {"prepared_epub": prepared_epub}
                    if prepared_epub is not None
                    else {}
                ),
            )
        )
        canonical_anchor_index = (
            metadata.canonical_anchor_index
            if metadata.canonical_anchor_index is not None
            else (anchor.index if anchor is not None else None)
        )
    now = utc_now()
    word_count_delta = 0
    new_counted_total: int | None = None
    new_counted_anchor_index: int | None = None
    if (
        metadata is not None
        and source_type in {SourceType.EPUB.value, SourceType.PLAIN_TEXT.value}
        and mode == "reading"
        and anchor is not None
        and anchor.kind == "sentence"
        and metadata.progress_unit == "sentence"
    ):
        validate_anchor_for_unit(
            anchor_kind=anchor.kind,
            anchor_index=int(canonical_anchor_index),
            expected_progress_unit=metadata.progress_unit,
            total=metadata.total,
        )
        unit_word_count = await db.scalar(
            select(SourceItemUnit.word_count).where(
                SourceItemUnit.source_id == metadata.canonical_source_id,
                SourceItemUnit.source_type == source_type,
                SourceItemUnit.status == "active",
            )
        )
        progress_insert = insert_for_session(db, ContentProgress).values(
            user_id=user_id,
            source_type=source_type,
            source_id=metadata.canonical_source_id,
            anchor_kind=anchor.kind,
            anchor_index=int(canonical_anchor_index),
            word_counted_total=0,
            created_at=now,
            last_activity_at=now,
            updated_at=now,
        )
        progress_insert = on_conflict_do_nothing_for_session(
            progress_insert,
            db,
            constraint="uq_content_progress_user_source",
            index_elements=["user_id", "source_type", "source_id"],
        )
        if update_resume:
            await db.execute(progress_insert)
        progress_stmt = select(ContentProgress).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == source_type,
            ContentProgress.source_id == metadata.canonical_source_id,
        )
        progress_result = await db.execute(
            with_for_update_if_supported(progress_stmt, db)
        )
        locked_progress = progress_result.scalar_one_or_none()
        if locked_progress is not None and update_resume:
            locked_progress.last_activity_at = now
        previous_counted_total = int(
            getattr(locked_progress, "word_counted_total", 0) or 0
        )
        previous_counted_anchor_index = getattr(
            locked_progress,
            "word_counted_anchor_index",
            None,
        )
        word_count_delta = calculate_reading_word_delta(
            word_count=int(unit_word_count or 0),
            progress_total=metadata.total,
            anchor_index=int(canonical_anchor_index),
            previous_counted_total=previous_counted_total,
            active_seconds_delta=active_seconds_delta,
            previous_counted_anchor_index=previous_counted_anchor_index,
        )
        if locked_progress is None and not update_resume:
            # Statistics must not manufacture a resume cursor before the first
            # conditional bookmark write succeeds. Preserve elapsed time below.
            word_count_delta = 0
        if word_count_delta > 0:
            new_counted_total = previous_counted_total + word_count_delta
            new_counted_anchor_index = int(canonical_anchor_index)
    stmt = insert_for_session(db, ContentActivityDaily).values(
        user_id=user_id,
        source_type=source_type,
        source_id=recorded_source_id,
        mode=mode,
        local_date=local_date,
        active_seconds=active_seconds_delta,
        word_count_delta=word_count_delta,
        created_at=now,
        updated_at=now,
    )
    stmt = on_conflict_do_update_for_session(
        stmt,
        db,
        constraint="uq_content_activity_daily_user_source_mode_date",
        index_elements=["user_id", "source_type", "source_id", "mode", "local_date"],
        set_={
            "active_seconds": ContentActivityDaily.active_seconds
            + active_seconds_delta,
            "word_count_delta": ContentActivityDaily.word_count_delta
            + word_count_delta,
            "updated_at": now,
        },
    ).returning(ContentActivityDaily)
    result = await db.execute(stmt)
    activity = result.scalar_one()
    if new_counted_total is not None and new_counted_anchor_index is not None:
        assert metadata is not None
        assert anchor is not None
        assert canonical_anchor_index is not None
        await db.execute(
            update(ContentProgress)
            .where(
                ContentProgress.user_id == user_id,
                ContentProgress.source_type == source_type,
                ContentProgress.source_id == metadata.canonical_source_id,
            )
            .values(
                **(
                    {
                        "anchor_kind": anchor.kind,
                        "anchor_index": case(
                            (
                                ContentProgress.anchor_index
                                > int(canonical_anchor_index),
                                ContentProgress.anchor_index,
                            ),
                            else_=int(canonical_anchor_index),
                        ),
                        "last_activity_at": now,
                    }
                    if update_resume
                    else {}
                ),
                word_counted_anchor_index=case(
                    (
                        func.coalesce(ContentProgress.word_counted_anchor_index, -1)
                        > new_counted_anchor_index,
                        ContentProgress.word_counted_anchor_index,
                    ),
                    else_=new_counted_anchor_index,
                ),
                word_counted_total=case(
                    (
                        ContentProgress.word_counted_total > new_counted_total,
                        ContentProgress.word_counted_total,
                    ),
                    else_=new_counted_total,
                ),
                # Do not rotate the compare token for a statistics-only update.
                updated_at=now if update_resume else ContentProgress.updated_at,
            )
        )
    if commit:
        await db.commit()
        await cache_service.bump_version_throttled("stats", user_id, 30)
    return activity
