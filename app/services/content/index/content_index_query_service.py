from dataclasses import dataclass, replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi import HTTPException
from sqlalchemy import (
    JSON,
    String,
    and_,
    case,
    cast,
    column,
    func,
    literal,
    or_,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.db import AsyncSessionFactory, open_async_session

from app.models.orm import (
    ContentProgress,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_source_id, parse_strict_source_id
from app.services.content_providers.pdf.page_tree_policy import (
    normalize_verified_pdf_load_policy,
)
from app.services.content_providers.pdf.source_identity import (
    PdfDocumentRevisionMismatchError,
    validate_pdf_source_identity,
)
from app.services.content.core.pdf_revision_mutation import lock_pdf_source_item
from app.services.content.core.library_entries import accessible_indexed_item_clause
from app.services.content.core.content_payloads import source_item_content_options
from app.services.content.core.source_item_reads import (
    SourceItemSummary,
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.content.core.cover_resource_service import (
    build_payload_cover_url,
    build_shelf_cover_resource,
)
from app.services.content.core.content_catalog_service import (
    EPUB_UNIT_METADATA_FIELDS,
    build_content_progress_payload,
    reading_unit_progress_status,
)
from app.services.content.reading.epub_unit_migration import (
    EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
)
from app.services.content.reading.instance_library_access import (
    is_instance_library_reading_book,
    source_item_detail,
    source_item_format,
)
from app.services.content.reading.local_book_library import CONVERTIBLE_FORMATS
from app.services.content.reading.visual_reading_library_service import (
    _derive_card_state,
    _problem_label,
    _progress_info,
    _progress_payload,
    _sort_key,
    normalize_comic_problem_reason,
)
from app.services.learning.progress_activity import progress_activity_at


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
BUILTIN_VISUAL_READING_SOURCE_ID = "builtin:visual-reading:local"
READING_INDEX_PENDING_STATUSES = {"discovered", "queued", "indexing"}
PLAIN_TEXT_SOURCE_FORMAT = "plain_text"
PDF_DOCUMENT_REVISION_PREFIX = "sha256:"


@dataclass(frozen=True)
class IndexedEpubResource:
    filename: str
    artifact_key: str
    chapter_index: int
    source_title: str
    chapter_title: str
    managed_item_id: int | None = None


@dataclass(frozen=True)
class IndexedEpubUnitIdentity:
    """Managed projection identity; titles remain in immutable fragment spans."""

    filename: str
    artifact_key: str
    chapter_index: int
    managed_item_id: int | None = None
    # Only for legacy articles lacking both block counts and nonempty blocks.
    # The index already ran the exact full-text sentence policy for this revision.
    classification_sentence_count: int | None = None


@dataclass(frozen=True)
class IndexedEpubAssetResource:
    """Book-level identity only; an image alias does not authorize a chapter."""

    filename: str
    artifact_key: str
    managed_item_id: int | None = None


@dataclass(frozen=True)
class IndexedPdfResource:
    filename: str
    document_revision: str
    source_size_bytes: int | None
    source_mtime_ns: int | None
    page_count: int
    pdf_load_policy: dict[str, Any] | None = None
    managed_item_id: int | None = None
    content_language: str | None = None


def _normalize_pdf_document_revision(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    if not normalized.startswith(PDF_DOCUMENT_REVISION_PREFIX):
        return None
    digest = normalized.removeprefix(PDF_DOCUMENT_REVISION_PREFIX)
    if len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
        return None
    return normalized


def _pdf_revision_unavailable(item: SourceItem, reason: str) -> ApplicationError:
    return ApplicationError(
        code="pdf.revision_unavailable",
        status_code=409,
        safe_message="The PDF index no longer matches the document.",
        diagnostic_fields={"item_id": item.item_id, "reason": reason},
        retryable=True,
    )


def pdf_revision_changed_error(resource: IndexedPdfResource) -> ApplicationError:
    return ApplicationError(
        code="pdf.revision_changed",
        status_code=409,
        safe_message="The PDF changed and must be reloaded.",
        safe_params={"current_document_revision": resource.document_revision},
        retryable=True,
    )


def require_pdf_document_revision(
    resource: IndexedPdfResource,
    requested_revision: str | None,
) -> None:
    if requested_revision is None:
        return
    normalized = _normalize_pdf_document_revision(requested_revision)
    if normalized == resource.document_revision:
        return
    raise pdf_revision_changed_error(resource)


def validate_indexed_pdf_file(
    resource: IndexedPdfResource,
    pdf_path: str | Path,
) -> None:
    try:
        validate_pdf_source_identity(
            pdf_path,
            expected_document_revision=resource.document_revision,
            expected_size_bytes=resource.source_size_bytes,
            expected_mtime_ns=resource.source_mtime_ns,
        )
    except PdfDocumentRevisionMismatchError as exc:
        raise pdf_revision_changed_error(resource) from exc


def _detail(item: Any) -> dict[str, Any]:
    return dict(source_item_detail(item))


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


async def _indexed_reading_matches(
    db: AsyncSession,
    user_id: str,
    source_type: str,
    item_reference: str,
    *,
    include_toc: bool = False,
    canonical_only: bool = False,
    max_matches: int = 1,
) -> list[tuple[SimpleNamespace, SimpleNamespace]]:
    """Canonical IDs win; legacy aliases retain newest-first EPUB/text order.

    The small stored catalog supplies classification and ordinary identity fields.
    Only target TOC/error metadata crosses this boundary; materialization obtains
    the full target separately. PDF callers request two matches to reject an
    ambiguous legacy alias, without loading its entire collision set.
    """
    if not canonical_only:
        exact = await _indexed_reading_matches(
            db,
            user_id,
            source_type,
            item_reference,
            include_toc=include_toc,
            canonical_only=True,
        )
        if exact:
            return exact
    catalog = SourceItem.catalog_metadata_json
    detail = SourceItem.detail_json
    legacy_keys = {
        "epub": (),
        "pdf": ("indexed_pdf_revision", "source_mtime_ns"),
        PLAIN_TEXT_SOURCE_FORMAT: ("owner_user_id",),
    }[source_type]
    aliases = [
        SourceItem.item_id == item_reference,
        func.trim(catalog["epub_filename"].as_string()) == item_reference,
        func.trim(catalog["filename"].as_string()) == item_reference,
    ]
    if source_type == "epub":
        aliases.extend(
            (
                catalog["indexed_epub_book_id"].as_string() == item_reference,
                catalog["book_id"].as_string() == item_reference,
            )
        )
    elif source_type == "pdf":
        aliases.extend(
            (
                catalog["indexed_pdf_item_id"].as_string() == item_reference,
                catalog["book_id"].as_string() == item_reference,
            )
        )
    else:
        aliases.extend(
            (
                catalog["filename"].as_string() == item_reference,
                catalog["text_hash"].as_string() == item_reference,
            )
        )
    failed_without_active = and_(
        or_(
            SourceItem.active_epub_artifact_key.is_(None),
            SourceItem.active_epub_artifact_key == "",
        ),
        SourceItem.index_status.in_(("failed", "migration_blocked")),
    )
    query = (
        select(
            SourceItem.id,
            SourceItem.item_id,
            SourceItem.item_type,
            SourceItem.title,
            SourceItem.size_bytes,
            SourceItem.checksum,
            SourceItem.active_epub_artifact_key,
            SourceItem.catalog_metadata_json,
            ContentSource.source_id,
            ContentSource.source_type,
            *(detail[key].label(key) for key in legacy_keys),
            case((failed_without_active, detail["index_error"])).label("index_error"),
            case(
                (
                    failed_without_active,
                    detail["epub_reference_migration_policy_version"],
                )
            ).label("epub_reference_migration_policy_version"),
            *((detail["toc"].label("toc"),) if include_toc else ()),
        )
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            accessible_indexed_item_clause(user_id),
            ContentSource.source_id == BUILTIN_READING_SOURCE_ID,
            ContentSource.source_type == "reading",
            ContentSource.status == "active",
            SourceItem.item_type == "book",
            SourceItem.status == "active",
            aliases[0] if canonical_only else or_(*aliases),
        )
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
        .execution_options(autoflush=False, yield_per=16)
    )
    if source_type in {"pdf", PLAIN_TEXT_SOURCE_FORMAT}:
        query = query.where(func.lower(SourceItem.source_format) == source_type)
    if source_type == PLAIN_TEXT_SOURCE_FORMAT:
        query = query.where(SourceItem.plain_text_owner_user_id == user_id)
    matches = []
    rows = await db.stream(query)
    try:
        async for row in rows:
            metadata = {
                **row.catalog_metadata_json,
                **{key: getattr(row, key) for key in legacy_keys},
                "index_error": row.index_error,
                "epub_reference_migration_policy_version": row.epub_reference_migration_policy_version,
            }
            if include_toc:
                metadata["toc"] = row.toc
            item = SimpleNamespace(
                id=row.id,
                item_id=row.item_id,
                item_type=row.item_type,
                title=row.title,
                size_bytes=row.size_bytes,
                checksum=row.checksum,
                active_epub_artifact_key=row.active_epub_artifact_key,
                detail_json=metadata,
            )
            source = SimpleNamespace(
                source_id=row.source_id, source_type=row.source_type
            )
            if source_type == PLAIN_TEXT_SOURCE_FORMAT:
                admitted_format = _owner_matches(metadata, user_id)
                matches_reference = _plain_text_item_matches(item, item_reference)
            else:
                admitted_format = is_instance_library_reading_book(source, item)
                matcher = (
                    _pdf_item_matches if source_type == "pdf" else _epub_item_matches
                )
                matches_reference = matcher(item, item_reference)
            if admitted_format and matches_reference:
                matches.append((item, source))
                if len(matches) >= max_matches:
                    break
    finally:
        await rows.close()
    return matches


async def resolve_indexed_epub_unit_resource(
    db: AsyncSession,
    source_id: str,
    *,
    user_id: str,
) -> IndexedEpubResource | None:
    """Snapshot identity and titles for existing learning-context callers."""
    return await _resolve_indexed_epub_unit(
        db, source_id, user_id=user_id, include_titles=True
    )


async def resolve_indexed_epub_unit_identity(
    db: AsyncSession, source_id: str, *, user_id: str
) -> IndexedEpubUnitIdentity | None:
    """Snapshot managed read identity without potentially giant title TEXT."""
    return await _resolve_indexed_epub_unit(
        db, source_id, user_id=user_id, include_titles=False
    )


async def _resolve_indexed_epub_unit(db, source_id, *, user_id, include_titles):
    detail = SourceItem.catalog_metadata_json
    # Native -> retains JSON type on both supported DBs (SQLite's ordinary
    # JSON_QUOTE(JSON_EXTRACT(...)) loses bool vs integer). Measure serialized
    # JSON, not the decoded string: SQLite length(text) stops at embedded NUL.
    count_json = SourceItemUnit.detail_json.op("->")("sentence_count")
    row = (
        await db.execute(
            select(
                SourceItem.id,
                SourceItem.item_type,
                SourceItem.active_epub_artifact_key,
                ContentSource.source_id,
                ContentSource.source_type,
                detail["local_book_id"].label("local_book_id"),
                detail["source_format"].label("source_format"),
                detail["storage_mode"].label("storage_mode"),
                detail["epub_filename"].label("epub_filename"),
                detail["filename"].label("filename"),
                SourceItemUnit.unit_index,
                *(
                    (
                        SourceItem.title.label("source_title"),
                        SourceItemUnit.title.label("chapter_title"),
                    )
                    if include_titles
                    else (
                        case(
                            (
                                and_(
                                    SourceItemUnit.detail_json[
                                        "artifact_key"
                                    ].as_string()
                                    == SourceItem.active_epub_artifact_key,
                                    # A text-only fallback count is len(sentences),
                                    # never a giant content scalar. Bound malformed
                                    # values in SQL before they cross into Python.
                                    func.length(cast(count_json, String)) <= 20,
                                ),
                                count_json,
                            ),
                            else_=None,
                        ).label("classification_sentence_count"),
                    )
                ),
            )
            .select_from(SourceItem)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .join(SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id)
            .where(SourceItemUnit.source_id == source_id)
            .where(accessible_indexed_item_clause(user_id))
            .where(SourceItemUnit.source_type == "epub")
            .where(SourceItemUnit.status == "active")
            .where(SourceItem.status == "active")
            .where(ContentSource.status == "active")
            .limit(1)
            .execution_options(autoflush=False)
        )
    ).first()
    if row is None:
        return None
    # Keep the classification owner's string/whitespace policy, including on
    # malformed metadata, without loading the SourceItem or its large detail.
    item = SimpleNamespace(
        item_type=row.item_type,
        detail_json={
            "local_book_id": row.local_book_id,
            "source_format": row.source_format,
        },
    )
    if not is_instance_library_reading_book(row, item):
        return None
    managed = row.storage_mode == "managed"
    identity = _epub_resource_identity(
        row.active_epub_artifact_key, row.epub_filename, row.filename
    )
    if identity is None or (
        managed and source_item_format(item) not in {"epub", *CONVERTIBLE_FORMATS}
    ):
        if managed:
            raise _incomplete_epub_resource_error()
        return None
    filename, artifact_key = identity
    identity = {
        "filename": filename,
        "artifact_key": artifact_key,
        "chapter_index": row.unit_index,
        "managed_item_id": row.id if managed else None,
    }
    if include_titles:
        return IndexedEpubResource(
            **identity, source_title=row.source_title, chapter_title=row.chapter_title
        )
    sentence_count = row.classification_sentence_count
    return IndexedEpubUnitIdentity(
        **identity,
        classification_sentence_count=(
            sentence_count
            if type(sentence_count) is int and sentence_count >= 0
            else None
        ),
    )


def _incomplete_epub_resource_error() -> ApplicationError:
    return ApplicationError(
        code="content.incomplete_publication",
        status_code=404,
        safe_message="This book is unavailable. Reopen it and try again.",
        headers={"Cache-Control": "private, no-store"},
    )


def _epub_resource_identity(
    active_artifact_key: object, epub_filename: object, original_filename: object
) -> tuple[str, str] | None:
    artifact_key = str(active_artifact_key or "").strip().lower()
    if len(artifact_key) != 64 or any(
        c not in "0123456789abcdef" for c in artifact_key
    ):
        return None
    filename = next(
        (
            value.strip()
            for value in (epub_filename, original_filename)
            if isinstance(value, str) and value.strip()
        ),
        None,
    )
    if not filename:
        return None
    return filename, artifact_key


async def resolve_indexed_epub_asset_resource(
    db: AsyncSession,
    source_id: str,
    *,
    user_id: str,
) -> IndexedEpubUnitIdentity | IndexedEpubAssetResource | None:
    """Admit an exact unit first, then a book alias without guessing its chapter."""
    indexed = await resolve_indexed_epub_unit_identity(db, source_id, user_id=user_id)
    if indexed is not None:
        return indexed
    parsed = parse_strict_source_id(source_id)
    if parsed is None or parsed.source_type != "epub" or parsed.unit_index < 0:
        return None

    # The subscription owner also serves legacy filename resolution. Keep its
    # SQL identity precedence rather than adding another alias/scan policy here.
    from app.services.content.subscription.source_subscription_service import (
        find_accessible_local_book_identity_snapshot,
    )

    item = await find_accessible_local_book_identity_snapshot(
        db, parsed.item_id, user_id=user_id
    )
    if item is None:
        return None
    managed = item.storage_mode == "managed"
    identity = (
        _epub_resource_identity(
            item.active_epub_artifact_key, item.epub_filename, item.filename
        )
        if item.source_format in {"epub", *CONVERTIBLE_FORMATS}
        else None
    )
    if identity is None:
        if managed:
            # A recognized managed item must never escape into filesystem repair.
            raise _incomplete_epub_resource_error()
        return None
    filename, artifact_key = identity
    return IndexedEpubAssetResource(
        filename=filename,
        artifact_key=artifact_key,
        managed_item_id=item.id if managed else None,
    )


async def resolve_indexed_epub_artifact_key(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> str | None:
    """Resolve the database-owned active key after normal access filtering."""

    rows = await _indexed_reading_matches(db, user_id, "epub", item_reference)
    if not rows:
        return None
    artifact_key = rows[0][0].active_epub_artifact_key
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

    rows = await _indexed_reading_matches(db, user_id, "epub", item_reference)
    return _current_epub_migration_blocker(rows[0][0]) if rows else None


async def resolve_indexed_epub_filename(
    session_factory: AsyncSessionFactory,
    user_id: str,
    item_reference: str,
    *,
    allow_too_many_units: bool = False,
) -> str | None:
    from app.services.content.subscription import source_subscription_service

    async with open_async_session(session_factory) as db:
        plan = await _resolve_indexed_epub_materialization(
            db, user_id, item_reference, allow_too_many_units=allow_too_many_units
        )
    if plan is None or isinstance(plan, str):
        return plan
    try:
        return (
            await source_subscription_service.materialize_local_book_epub_in_sessions(
                session_factory, plan, user_id=user_id
            )
        )
    except ValueError as exc:
        raise ApplicationError(
            code="content.local_book_conversion_failed",
            status_code=422,
            safe_message="The local book could not be converted.",
            safe_params={"item_id": plan.item_id},
        ) from exc


async def _resolve_indexed_epub_materialization(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
    *,
    allow_too_many_units: bool = False,
):
    rows = await _indexed_reading_matches(db, user_id, "epub", item_reference)
    if not rows:
        return None
    item, source = rows[0]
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
                local_book_epub_materialization,
            )

            # Conversion compares a complete immutable target snapshot after file
            # work. That legitimate one-book read must not become a shelf scan.
            target = await db.scalar(
                select(SourceItem)
                .options(source_item_content_options())
                .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                .where(
                    SourceItem.id == item.id,
                    SourceItem.status == "active",
                    ContentSource.status == "active",
                    accessible_indexed_item_clause(user_id),
                )
                .execution_options(populate_existing=True)
            )
            return (
                local_book_epub_materialization(target) if target is not None else None
            )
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
        raise ApplicationError(
            code="content.local_book_conversion_failed",
            status_code=422,
            safe_message="The local book could not be converted.",
            diagnostic_fields={
                "item_id": item.item_id,
                "index_error": index_error
                if isinstance(index_error, str)
                else "indexing failed",
            },
            safe_params={"item_id": item.item_id},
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
) -> list[tuple[SourceItemSummary, SimpleNamespace]]:
    result = await db.execute(
        select(
            *source_item_summary_columns(),
            ContentSource.source_id.label("catalog_source_id"),
            ContentSource.source_type.label("catalog_source_type"),
            SourceItem.detail_json.op("->")("owner_user_id").label("plain_text_owner"),
        )
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(func.lower(SourceItem.source_format) == PLAIN_TEXT_SOURCE_FORMAT)
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )
    items: list[tuple[SourceItemSummary, SimpleNamespace]] = []
    for row in result.mappings():
        item = source_item_summary_from_row(row)
        detail = item.catalog_metadata
        if (
            str(detail.get("source_format") or "").lower() == PLAIN_TEXT_SOURCE_FORMAT
            and isinstance(row["plain_text_owner"], str)
            and row["plain_text_owner"] == user_id
        ):
            items.append(
                (
                    item,
                    SimpleNamespace(
                        source_id=row["catalog_source_id"],
                        source_type=row["catalog_source_type"],
                    ),
                )
            )
    return items


async def _indexed_pdf_items(
    db: AsyncSession, user_id: str
) -> list[tuple[SourceItemSummary, SimpleNamespace]]:
    result = await db.execute(
        select(
            *source_item_summary_columns(),
            ContentSource.source_id.label("catalog_source_id"),
            ContentSource.source_type.label("catalog_source_type"),
            SourceItem.detail_json.op("->")("page_count").label("pdf_page_count"),
        )
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(accessible_indexed_item_clause(user_id))
        .where(func.lower(SourceItem.source_format) == "pdf")
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )
    items: list[tuple[SourceItemSummary, SimpleNamespace]] = []
    for row in result.mappings():
        item = source_item_summary_from_row(row)
        source = SimpleNamespace(
            source_id=row["catalog_source_id"],
            source_type=row["catalog_source_type"],
        )
        if str(item.catalog_metadata.get("source_format") or "").lower() != "pdf":
            continue
        if is_instance_library_reading_book(source, item):
            items.append(
                (
                    replace(
                        item,
                        catalog_metadata={
                            **item.catalog_metadata,
                            "page_count": row["pdf_page_count"],
                        },
                    ),
                    source,
                )
            )
    return items


async def _exact_indexed_pdf_item(
    db: AsyncSession,
    item_reference: str,
    *,
    user_id: str,
) -> tuple[SimpleNamespace, SimpleNamespace] | None:
    """Preserve canonical PDF precedence with one narrow admitted snapshot."""
    rows = await _indexed_reading_matches(
        db, user_id, "pdf", item_reference, canonical_only=True
    )
    return rows[0] if rows else None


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


async def resolve_indexed_pdf_resource(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> IndexedPdfResource | None:
    exact_match = await _exact_indexed_pdf_item(db, item_reference, user_id=user_id)
    if exact_match is not None:
        matches = [exact_match]
    else:
        matches = await _indexed_reading_matches(
            db, user_id, "pdf", item_reference, max_matches=2
        )
    if not matches:
        return None
    if len(matches) != 1:
        raise _pdf_revision_unavailable(
            matches[0][0],
            "ambiguous_source_mapping",
        )

    item, _source = matches[0]
    detail = _detail(item)
    if detail.get("index_status") != "indexed":
        raise _pdf_revision_unavailable(
            item,
            str(detail.get("index_status") or "not_indexed"),
        )

    document_revision = _normalize_pdf_document_revision(item.checksum)
    indexed_revision = _normalize_pdf_document_revision(
        detail.get("indexed_pdf_revision")
    )
    if document_revision is None or indexed_revision != document_revision:
        raise _pdf_revision_unavailable(item, "source_revision_mismatch")

    unit = (
        (
            await db.execute(
                select(
                    SourceItemUnit.progress_total,
                    *(
                        SourceItemUnit.detail_json.op("->")(field).label(field)
                        for field in (
                            "document_revision",
                            "language_revision",
                            "content_language",
                            "source_mtime_ns",
                            "source_size_bytes",
                            "page_count",
                            "pdf_load_policy",
                        )
                    ),
                ).where(
                    SourceItemUnit.source_item_id == item.id,
                    SourceItemUnit.source_type == "pdf",
                    SourceItemUnit.unit_index == 0,
                    SourceItemUnit.status == "active",
                )
            )
        )
        .mappings()
        .one_or_none()
    )
    if unit is None:
        raise _pdf_revision_unavailable(item, "active_unit_missing")

    unit_detail = dict(unit)
    unit_revision = _normalize_pdf_document_revision(
        unit_detail.get("document_revision")
    )
    if unit_revision != document_revision:
        raise _pdf_revision_unavailable(item, "unit_revision_mismatch")

    source_mtime_ns = unit_detail.get("source_mtime_ns")
    if not isinstance(source_mtime_ns, int):
        source_mtime_ns = None
    item_mtime_ns = detail.get("source_mtime_ns")
    if (
        source_mtime_ns is not None
        and isinstance(item_mtime_ns, int)
        and source_mtime_ns != item_mtime_ns
    ):
        raise _pdf_revision_unavailable(item, "source_stat_mismatch")

    source_size_bytes = unit_detail.get("source_size_bytes")
    if not isinstance(source_size_bytes, int):
        source_size_bytes = (
            item.size_bytes if isinstance(item.size_bytes, int) else None
        )
    if (
        source_size_bytes is not None
        and isinstance(item.size_bytes, int)
        and source_size_bytes != item.size_bytes
    ):
        raise _pdf_revision_unavailable(item, "source_stat_mismatch")

    page_count = int(unit["progress_total"] or unit_detail.get("page_count") or 0)
    if page_count <= 0:
        raise _pdf_revision_unavailable(item, "page_count_missing")

    pdf_load_policy = normalize_verified_pdf_load_policy(
        unit_detail.get("pdf_load_policy"),
        expected_page_count=page_count,
    )

    return IndexedPdfResource(
        filename=_filename(item),
        document_revision=document_revision,
        source_size_bytes=source_size_bytes,
        source_mtime_ns=source_mtime_ns,
        page_count=page_count,
        pdf_load_policy=pdf_load_policy,
        content_language=unit_detail.get("content_language")
        if unit_detail.get("language_revision") == document_revision
        else None,
        managed_item_id=item.id if detail.get("storage_mode") == "managed" else None,
    )


async def lock_indexed_pdf_revision(
    db: AsyncSession,
    *,
    user_id: str,
    item_reference: str,
    expected_revision: str,
) -> IndexedPdfResource:
    """Lock the source row and revalidate one short PDF mutation phase."""

    exact_match = await _exact_indexed_pdf_item(db, item_reference, user_id=user_id)
    if exact_match is not None:
        matches = [exact_match[0]]
    else:
        rows = await _indexed_reading_matches(
            db, user_id, "pdf", item_reference, max_matches=2
        )
        matches = [item for item, _source in rows]
    if not matches:
        raise HTTPException(status_code=404, detail="PDF source not found.")
    if len(matches) != 1:
        raise _pdf_revision_unavailable(matches[0], "ambiguous_source_mapping")
    item = matches[0]
    locked = await lock_pdf_source_item(db, source_item_id=item.id)
    if locked is None:
        raise HTTPException(status_code=404, detail="PDF source not found.")
    resource = await resolve_indexed_pdf_resource(
        db,
        user_id=user_id,
        item_reference=item_reference,
    )
    if resource is None:
        raise HTTPException(status_code=404, detail="PDF source not found.")
    require_pdf_document_revision(resource, expected_revision)
    return resource


async def resolve_indexed_pdf_filename(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> str | None:
    resource = await resolve_indexed_pdf_resource(
        db,
        user_id=user_id,
        item_reference=item_reference,
    )
    return resource.filename if resource is not None else None


async def list_indexed_epub_catalog(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    # The stored projection is updated atomically by the database on every
    # metadata write. Reading the catalog never parses the large alias graph.
    result = await db.execute(
        select(
            SourceItem.id,
            SourceItem.item_id,
            SourceItem.item_type,
            SourceItem.title,
            SourceItem.cover_url,
            SourceItem.summary,
            SourceItem.size_bytes,
            SourceItem.checksum,
            SourceItem.active_epub_artifact_key,
            ContentSource.source_id,
            ContentSource.source_type,
            SourceItem.catalog_metadata_json,
        )
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            accessible_indexed_item_clause(user_id),
            ContentSource.source_id == BUILTIN_READING_SOURCE_ID,
            ContentSource.source_type == "reading",
            ContentSource.status == "active",
            SourceItem.item_type == "book",
            SourceItem.status == "active",
        )
        .order_by(SourceItem.updated_at.desc(), SourceItem.id.desc())
    )
    rows = result.all()
    unit_counts = (
        dict(
            (
                await db.execute(
                    select(SourceItemUnit.source_item_id, func.count(SourceItemUnit.id))
                    .where(
                        SourceItemUnit.source_item_id.in_([row.id for row in rows]),
                        SourceItemUnit.status == "active",
                    )
                    .group_by(SourceItemUnit.source_item_id)
                )
            ).all()
        )
        if rows
        else {}
    )
    items: list[dict[str, Any]] = []
    for row in rows:
        detail = row.catalog_metadata_json
        item = SimpleNamespace(
            id=row.id,
            item_id=row.item_id,
            item_type=row.item_type,
            cover_url=row.cover_url,
            checksum=row.checksum,
            active_epub_artifact_key=row.active_epub_artifact_key,
            detail_json=detail,
        )
        if not is_instance_library_reading_book(row, item):
            continue
        cover = build_shelf_cover_resource(item, include_cover=True)
        items.append(
            {
                "id": row.item_id,
                "filename": _filename(item),
                "title": row.title,
                "cover_url": build_payload_cover_url(item),
                "thumbnail_url": cover.thumbnail_url if cover else None,
                "summary": row.summary,
                "size_bytes": row.size_bytes,
                # The legacy Reading fallback may have no current indexed count.
                # Do not advertise stale units as a ready zero/count in that case.
                "article_count": (
                    None
                    if not row.active_epub_artifact_key
                    and detail.get("index_status")
                    in {*READING_INDEX_PENDING_STATUSES, "too_many_units"}
                    else unit_counts.get(row.id, 0)
                ),
                **{
                    key: detail[key]
                    for key in (
                        "author",
                        "lang",
                        "source_format",
                        "indexed_epub_book_id",
                        "index_status",
                        "epub_parse_quality_status",
                        "epub_parse_warning_count",
                    )
                },
            }
        )
    return items


@dataclass(frozen=True)
class _IndexedUnitMetadata:
    unit_index: int
    title: str
    preview: str | None
    source_id: str
    source_type: str
    progress_total: int
    content_profile: str | None
    progress_unit: str
    capabilities_json: dict[str, Any]
    metadata: dict[str, Any]


def _unit_payload(
    unit: _IndexedUnitMetadata, *, lightweight: bool = False
) -> dict[str, Any]:
    detail = unit.metadata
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
        progress_row = progress_by_source_id.get(str(unit.get("source_id") or ""))
        content_progress = build_content_progress_payload(progress_row, progress_total)
        unit["content_progress"] = content_progress
        unit["status"] = reading_unit_progress_status(
            progress_row, int(content_progress["current_index"]), progress_total
        )


def _normalize_pagination(
    limit: int | None,
    offset: int | None,
) -> tuple[int | None, int]:
    safe_limit = None if limit is None else max(int(limit), 0)
    safe_offset = max(int(offset or 0), 0)
    return safe_limit, safe_offset


def _unit_metadata_object(db: AsyncSession, fields: tuple[str, ...]):
    """Project one finite JSON object, parsing each unit document only once.

    Per-key result columns multiply both PostgreSQL JSON parsing and driver
    decoders. Aggregate admitted keys instead; missing keys stay absent while
    explicit nulls and all JSON value types retain their original meaning.
    """
    detail = SourceItemUnit.detail_json
    if db.get_bind().dialect.name == "postgresql":
        document = case(
            (func.json_typeof(detail) == "object", detail),
            else_=literal({}, type_=JSON),
        )
        pairs = func.json_each(document).table_valued(
            column("key", String), column("value", JSON)
        )
        value = pairs.c.value
        aggregate = func.json_object_agg(pairs.c.key, value, type_=JSON)
    else:
        document = case(
            (func.json_type(detail) == "object", detail),
            else_=literal({}, type_=JSON),
        )
        pairs = func.json_each(document).table_valued(
            column("key", String), column("value", JSON), column("type", String)
        )
        # SQLite json_each exposes primitive SQL values; restore JSON subtypes
        # only for containers and booleans, not strings that happen to be JSON.
        value = case(
            (pairs.c.type.in_(("array", "object")), func.json(pairs.c.value)),
            (pairs.c.type == "true", func.json("true")),
            (pairs.c.type == "false", func.json("false")),
            else_=pairs.c.value,
        )
        aggregate = func.json_group_object(pairs.c.key, value, type_=JSON)
    return (
        select(aggregate)
        .select_from(pairs)
        .where(pairs.c.key.in_(fields))
        .correlate(SourceItemUnit)
        .scalar_subquery()
    )


async def _active_units(
    db: AsyncSession,
    source_item_id: int,
    *,
    limit: int | None = None,
    offset: int = 0,
    lightweight: bool = False,
) -> tuple[list[_IndexedUnitMetadata], int, int | None, int]:
    safe_limit, safe_offset = _normalize_pagination(limit, offset)
    filters = (
        SourceItemUnit.source_item_id == source_item_id,
        SourceItemUnit.status == "active",
    )
    total_units = int(
        await db.scalar(select(func.count(SourceItemUnit.id)).where(*filters)) or 0
    )
    metadata = (
        SourceItemUnit.detail_json.op("->")("sentence_count")
        if lightweight
        else _unit_metadata_object(db, ("sentence_count", *EPUB_UNIT_METADATA_FIELDS))
    )
    columns = (
        SourceItemUnit.unit_index,
        SourceItemUnit.title,
        SourceItemUnit.preview,
        SourceItemUnit.source_id,
        SourceItemUnit.source_type,
        SourceItemUnit.progress_total,
        SourceItemUnit.content_profile,
        SourceItemUnit.progress_unit,
        SourceItemUnit.capabilities_json,
        metadata.label("unit_metadata"),
    )
    query = (
        select(*columns)
        .where(*filters)
        .order_by(SourceItemUnit.unit_index.asc())
        .offset(safe_offset)
    )
    if safe_limit is not None:
        query = query.limit(safe_limit)
    units_result = await db.execute(query)
    units = [
        _IndexedUnitMetadata(
            **{
                field: row[field]
                for field in (
                    "unit_index",
                    "title",
                    "preview",
                    "source_id",
                    "source_type",
                    "progress_total",
                    "content_profile",
                    "progress_unit",
                    "capabilities_json",
                )
            },
            metadata=(
                {"sentence_count": row["unit_metadata"]}
                if lightweight
                else dict(row["unit_metadata"] or {})
            ),
        )
        for row in units_result.mappings()
    ]
    return units, total_units, safe_limit, safe_offset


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
    if source_type in {"epub", "pdf", PLAIN_TEXT_SOURCE_FORMAT}:
        rows = await _indexed_reading_matches(
            db, user_id, source_type, item_id, include_toc=True
        )
        item = rows[0][0] if rows else None
        source = rows[0][1] if rows else None
    elif source_type == "comic":
        result = await db.execute(
            select(*source_item_summary_columns())
            .select_from(SourceItem)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID)
            .where(ContentSource.status == "active")
            .where(accessible_indexed_item_clause(user_id))
            .where(SourceItem.item_id == item_id)
            .where(SourceItem.status == "active")
            .limit(1)
        )
        row = result.mappings().one_or_none()
        item = source_item_summary_from_row(row) if row is not None else None
    else:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    if item is None:
        raise HTTPException(status_code=404, detail="Indexed content item not found")

    if source_type == "epub" and source is not None:
        migration_blocker = _current_epub_migration_blocker(item)
        if migration_blocker is not None:
            raise ApplicationError(
                code="epub.migration_blocked",
                status_code=422,
                safe_message=(
                    "Saved reading and review positions are being migrated. "
                    "Learning data remains preserved."
                ),
                safe_params={
                    "index_status": "migration_blocked",
                    "policy_version": migration_blocker.get(
                        "epub_reference_migration_policy_version"
                    ),
                },
            )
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
        lightweight=lightweight,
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
        "document_revision": item.active_epub_artifact_key or item.checksum,
        "offset": safe_offset,
        "limit": safe_limit,
        "has_more": safe_offset + len(units) < total_units,
        "toc": _detail(item).get("toc") or [],
        "units": unit_payloads,
    }


async def _comic_progress_by_source_id(
    db: AsyncSession, user_id: str
) -> dict[str, ContentProgress]:
    # History is not membership. Keep unavailable indexed units eligible only
    # for current members, so their missing-file placeholders remain available.
    admitted_unit = (
        select(SourceItemUnit.id)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItemUnit.source_id == ContentProgress.source_id,
            SourceItemUnit.source_type == "comic",
            ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID,
            accessible_indexed_item_clause(user_id),
            # Available cards must advertise the same exact revision as the
            # reader. Keep unavailable members' history for missing-file cards;
            # neither projection migrates or discards their stored positions.
            or_(
                SourceItem.status != "active",
                ContentSource.status != "active",
                and_(
                    ContentProgress.document_revision
                    == SourceItem.detail_json["document_revision"].as_string(),
                    SourceItemUnit.detail_json["document_revision"].as_string()
                    == SourceItem.detail_json["document_revision"].as_string(),
                ),
            ),
        )
        .correlate(ContentProgress)
        .exists()
    )
    result = await db.execute(
        select(ContentProgress).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == "comic",
            ContentProgress.anchor_kind == "page",
            admitted_unit,
        )
    )
    return {str(row.source_id): row for row in result.scalars().all()}


async def list_indexed_comic_catalog(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    progress_by_source_id = await _comic_progress_by_source_id(db, user_id)
    comic_fields = (
        "metadata",
        "page_count",
        "problem_reason",
        "format",
        "cover_asset_path",
    )
    result = await db.execute(
        select(
            *source_item_summary_columns(),
            *(
                SourceItem.detail_json.op("->")(field).label(f"comic__{field}")
                for field in comic_fields
            ),
        )
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .where(accessible_indexed_item_clause(user_id))
        .where(SourceItem.status == "active")
        .order_by(SourceItem.title.asc(), SourceItem.id.asc())
    )
    items: list[dict[str, Any]] = []
    seen_source_ids: set[str] = set()
    for row in result.mappings():
        item = source_item_summary_from_row(row)
        detail = {
            **item.catalog_metadata,
            **{field: row[f"comic__{field}"] for field in comic_fields},
        }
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
        activity_at = progress_activity_at(progress) if progress else None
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
                "last_read_at": activity_at.isoformat() if activity_at else None,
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
        activity_at = progress_activity_at(progress)
        updated_at = activity_at.isoformat() if activity_at else None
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
