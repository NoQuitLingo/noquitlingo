import hashlib
from app.language_core import resolve_language_context
from app.language_core.material import language_fields
import json
import logging
from dataclasses import dataclass
from typing import Any, TYPE_CHECKING

if TYPE_CHECKING:
    from app.services.content.reading.epub_import_publication import EpubImportIndex

from sqlalchemy import JSON, Text, cast, func, literal, select, type_coerce
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Load

from app.config import settings

from app.core.datetime_utils import utc_now
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.cover_variant_schemas import PreparedCoverVariants
from app.services.content.core.cover_resource_service import (
    build_local_book_cover_asset_url,
)
from app.services.content.core.content_publication_guard import lock_content_publication
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.index.managed_build_policy import record_managed_build_policy
from app.services.content.index.content_index_repository import (
    cleanup_stale_units,
    update_generation_progress,
    upsert_source_item_unit,
)
from app.services.content.reading.book_conversion_service import (
    LOCAL_BOOK_MATERIALIZATION_VERSION,
)
from app.services.content.reading.epub_access_backfill import (
    EpubAccessSidecarBackfillSummary,
    backfill_missing_epub_access_sidecars,
)
from app.services.content.reading.epub_parse_reports import attach_parse_report
from app.services.content.reading.epub_index_builder import (
    EpubIndexCandidate,
    build_epub_index_candidate,
)
from app.services.content.reading.epub_unit_migration import (
    EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    EpubReviewReferenceMigrationError,
    build_epub_unit_alias_payload,
    build_epub_unit_identity_signatures,
    merge_epub_unit_alias_payload,
    migrate_epub_unit_references_or_raise,
)
from app.services.content.reading.instance_library_access import (
    is_managed_upload_reading_book,
)
from app.services.content.reading.local_book_library import CONVERTIBLE_FORMATS
from app.services.content.subscription.source_subscription_service import (
    materialize_local_book_epub,
)
from app.services.content_providers.epub.artifact import (
    EPUB_ARTIFACT_SCHEMA_VERSION,
    EPUB_PARSER_SCHEMA_VERSION,
    current_epub_schema_identity,
)
from app.services.content_providers.epub.artifact_store import (
    get_default_epub_artifact_store,
)
from app.services.content_providers.epub.rich_content import (
    EPUB_RICH_DOCUMENT_SCHEMA_VERSION,
)
from app.services.content_providers.epub_provider import EpubProvider
from app.services.content_providers.pdf.page_tree_policy import (
    normalize_verified_pdf_load_policy,
)
from app.services.content_providers.pdf.provider import PdfProvider
from app.services.core.process_isolation import (
    FreshProcessLimitError,
    run_in_fresh_process,
)
from app.services.core.source_id import (
    EPUB_INDEX_SCHEMA_VERSION,
    EPUB_UNIT_MODEL_VERSION,
    parse_source_id,
)


logger = logging.getLogger(__name__)

BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
EPUB_WORD_COUNT_MODEL_VERSION = 2
PDF_UNIT_MODEL_VERSION = 4
MAX_READING_INDEX_UNITS_PER_ITEM = 5000
EPUB_CANDIDATE_REFERENCE_MIGRATION_BLOCKED = "reference_migration_blocked"
EPUB_CANDIDATE_WORKER_LIMIT_EXCEEDED = "worker_resource_limit"


@dataclass(frozen=True)
class PdfIndexManifestRequest:
    item_id: str
    filename: str
    document_revision: str
    source_size_bytes: int | None
    source_mtime_ns: int | None


def _retain_epub_artifact_for_grace(artifact_key: str) -> None:
    if not get_default_epub_artifact_store().retain_for_grace(artifact_key):
        logger.warning(
            "Retiring EPUB artifact was already missing: artifact_key=%s",
            artifact_key,
        )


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


def _resolve_pdf_filename(item: SourceItem) -> str | None:
    detail = _detail_dict(item)
    value = detail.get("filename") or detail.get("library_rel_path")
    if isinstance(value, str) and value.strip():
        return value.strip()
    item_id = item.item_id or ""
    if item_id.endswith(".pdf"):
        return item_id
    return None


def _source_format(item: SourceItem) -> str:
    return str(_detail_dict(item).get("source_format") or "").lower()


def _has_stale_epub_projection_schema(item: SourceItem) -> bool:
    """Identify explicitly older local projections that must be rebuilt."""

    detail = _detail_dict(item)
    expected = {
        "epub_parser_schema_version": EPUB_PARSER_SCHEMA_VERSION,
        "epub_document_schema_version": EPUB_RICH_DOCUMENT_SCHEMA_VERSION,
        "epub_index_schema_version": EPUB_INDEX_SCHEMA_VERSION,
    }
    found_older = False
    for key, current in expected.items():
        stored = detail.get(key)
        if stored is None:
            continue
        try:
            stored_version = int(stored)
        except (TypeError, ValueError):
            return False
        if stored_version > current:
            return False
        found_older = found_older or stored_version < current
    return found_older


def _is_pdf_item(item: SourceItem) -> bool:
    return _source_format(item) == "pdf"


def _should_materialize_local_epub(item: SourceItem) -> bool:
    detail = _detail_dict(item)
    return isinstance(detail.get("local_book_id"), str) and _source_format(item) in {
        "epub",
        *CONVERTIBLE_FORMATS,
    }


def _has_failed_local_materialization(item: SourceItem) -> bool:
    detail = _detail_dict(item)
    if not isinstance(detail.get("local_book_id"), str):
        return False
    if detail.get("index_status") != "failed":
        return False
    fingerprint = detail.get("index_fingerprint")
    if not isinstance(fingerprint, str):
        return item.checksum is None
    return fingerprint == _materialization_fingerprint(item)


def _has_current_terminal_index_status(
    item: SourceItem,
    filename: str,
    status: str,
) -> bool:
    detail = _detail_dict(item)
    try:
        migration_policy_version = int(
            detail.get("epub_reference_migration_policy_version") or 0
        )
    except (TypeError, ValueError):
        migration_policy_version = 0
    if (
        status == "migration_blocked"
        and migration_policy_version != EPUB_REFERENCE_MIGRATION_POLICY_VERSION
    ):
        return False
    if detail.get("index_status") != status:
        return False

    stored_fingerprint = detail.get("index_fingerprint")
    current_fingerprint = _fingerprint(item, filename)
    if stored_fingerprint == current_fingerprint:
        return True

    # A legacy row may have been indexed before its known source size was
    # persisted. Check that one exact historical fingerprint so metadata
    # healing does not force a semantically identical EPUB rebuild.
    if (
        item.checksum
        and item.size_bytes is not None
        and stored_fingerprint == _fingerprint(item, filename, size_bytes=None)
    ):
        detail["index_fingerprint"] = current_fingerprint
        item.detail_json = detail
        return True
    return False


def _too_many_units_still_exceeds_current_limit(item: SourceItem) -> bool:
    detail = _detail_dict(item)
    try:
        indexed_units = int(detail.get("indexed_units") or 0)
    except (TypeError, ValueError):
        indexed_units = 0
    return indexed_units > MAX_READING_INDEX_UNITS_PER_ITEM


async def _persist_index_progress(db: AsyncSession, *, commit: bool) -> None:
    if commit:
        await db.commit()
    else:
        await db.flush()


def _runtime_item_payload(
    item: SourceItem,
    source: ContentSource,
    *,
    filename: str | None = None,
) -> dict[str, Any]:
    detail = _detail_dict(item)
    return {
        "item_db_id": item.id,
        "item_id": item.item_id,
        "title": item.title,
        "source_id": source.source_id,
        "filename": filename,
        "library_rel_path": detail.get("library_rel_path"),
    }


async def _update_runtime_progress(
    db: AsyncSession,
    *,
    generation: int,
    stats: dict[str, Any],
    phase: str,
    processed_items: int,
    total_items: int,
    current_item: dict[str, Any] | None = None,
) -> None:
    payload = dict(stats)
    payload.update(
        {
            "phase": phase,
            "processed_items": processed_items,
            "total_items": total_items,
            "current_item": current_item,
        }
    )
    await update_generation_progress(db, "reading", generation, payload)


async def refresh_builtin_reading_source_items(db: AsyncSession) -> int:
    from app.services.content.subscription.source_subscription_service import (
        refresh_builtin_local_source_items,
    )

    return await refresh_builtin_local_source_items(
        db,
        BUILTIN_READING_SOURCE_ID,
        commit=False,
    )


_USE_ITEM_SIZE = object()


def _fingerprint(
    item: SourceItem,
    filename: str,
    *,
    size_bytes: int | None | object = _USE_ITEM_SIZE,
) -> str:
    return _fingerprint_from_metadata(
        item, filename, _detail_dict(item), size_bytes=size_bytes
    )


def _fingerprint_from_metadata(
    item: SourceItem,
    filename: str,
    detail: dict[str, Any],
    *,
    size_bytes: int | None | object = _USE_ITEM_SIZE,
) -> str:
    source_format = detail.get("source_format")
    payload: dict[str, Any] = {
        "checksum": item.checksum,
        "filename": filename,
        "size_bytes": item.size_bytes if size_bytes is _USE_ITEM_SIZE else size_bytes,
        "source_format": source_format,
        "unit_model_version": PDF_UNIT_MODEL_VERSION,
    }
    if source_format != "pdf":
        payload.update(current_epub_schema_identity())
    if filename == "local-materialization":
        payload["local_book_materialization_version"] = (
            LOCAL_BOOK_MATERIALIZATION_VERSION
        )
    encoded = json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _materialization_fingerprint(item: SourceItem) -> str:
    return _fingerprint(item, "local-materialization")


async def _indexed_epub_units_missing_word_count(
    db: AsyncSession,
    item: SourceItem,
) -> bool:
    count = await db.scalar(
        select(func.count(SourceItemUnit.id)).where(
            SourceItemUnit.source_item_id == item.id,
            SourceItemUnit.source_type == "epub",
            SourceItemUnit.status == "active",
            SourceItemUnit.word_count <= 0,
        )
    )
    return bool(count)


def _epub_word_count_model_version(item: SourceItem) -> int | None:
    raw = _detail_dict(item).get("epub_word_count_model_version")
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def _mark_epub_word_count_model_current(item: SourceItem) -> None:
    detail = _detail_dict(item)
    detail["epub_word_count_model_version"] = EPUB_WORD_COUNT_MODEL_VERSION
    item.detail_json = detail
    item.updated_at = utc_now()


def _skip_reason_for_missing_filename(item: SourceItem, source: ContentSource) -> str:
    if source.source_id == BUILTIN_READING_SOURCE_ID:
        return (
            "awaiting_local_epub"
            if _should_materialize_local_epub(item)
            else "unsupported_local_format"
        )
    return "missing_epub_file"


def _build_entries_for_filename(filename: str) -> EpubIndexCandidate:
    """Build one coherent EPUB candidate without inferring identity from entries."""

    return build_epub_index_candidate(EpubProvider(), filename)


async def _build_epub_candidate_in_fresh_process(
    filename: str,
) -> EpubIndexCandidate:
    from app.services.content.reading.epub_worker import epub_worker_slot

    async with epub_worker_slot():
        return await run_in_fresh_process(
            _build_entries_for_filename,
            filename,
            timeout_seconds=settings.CONTENT_INDEX_EPUB_WORKER_TIMEOUT_SECONDS or None,
            max_rss_bytes=settings.CONTENT_INDEX_EPUB_WORKER_MAX_RSS_BYTES,
        )


def _zero_indexable_candidate_error(candidate: EpubIndexCandidate) -> str:
    metrics = candidate.parse_report.get("metrics")
    useful_units = (
        metrics.get("useful_unit_count") if isinstance(metrics, dict) else None
    )
    if useful_units is None:
        useful_units = candidate.parse_report.get("useful_unit_count")
    return (
        "EPUB produced zero indexable units: "
        f"articles={candidate.article_count} "
        f"quality={candidate.parse_quality_status or 'unknown'} "
        f"useful_units={useful_units if useful_units is not None else 'unknown'}"
    )


def _normalized_pdf_revision(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    digest = normalized.removeprefix("sha256:")
    if (
        not normalized.startswith("sha256:")
        or len(digest) != 64
        or any(char not in "0123456789abcdef" for char in digest)
    ):
        return None
    return normalized


def _pdf_index_manifest_request(
    item: SourceItem,
    filename: str,
) -> PdfIndexManifestRequest:
    document_revision = _normalized_pdf_revision(item.checksum)
    if document_revision is None:
        raise RuntimeError("PDF indexing requires a SHA-256 document revision")
    source_mtime_ns = _detail_dict(item).get("source_mtime_ns")
    return PdfIndexManifestRequest(
        item_id=item.item_id,
        filename=filename,
        document_revision=document_revision,
        source_size_bytes=(
            int(item.size_bytes) if item.size_bytes is not None else None
        ),
        source_mtime_ns=(
            int(source_mtime_ns) if isinstance(source_mtime_ns, int) else None
        ),
    )


def _build_pdf_unit_index_entries_from_request(
    request: PdfIndexManifestRequest,
) -> tuple[str, list[dict[str, Any]]]:
    provider = PdfProvider()
    units_payload = provider.get_units(
        request.filename,
        item_id=request.item_id,
        expected_document_revision=request.document_revision,
        expected_source_size_bytes=request.source_size_bytes,
        expected_source_mtime_ns=request.source_mtime_ns,
    )
    entries: list[dict[str, Any]] = []
    for unit in units_payload.get("units") or []:
        page_count = int(unit.get("progress_total") or 0)
        pdf_load_policy = normalize_verified_pdf_load_policy(
            unit.get("pdf_load_policy"),
            expected_page_count=page_count,
        )
        entries.append(
            {
                "source_id": unit["source_id"],
                "source_type": "pdf",
                "unit_index": int(unit["index"]),
                "title": unit["title"],
                "preview": unit.get("preview"),
                "progress_unit": unit["progress_unit"],
                "progress_total": page_count,
                "content_profile": unit.get("content_profile") or "fixed_layout",
                "capabilities_json": dict(unit.get("capabilities") or {}),
                "detail_json": {
                    "filename": request.filename,
                    **language_fields(unit),
                    "page_count": page_count,
                    "pdf_unit_model_version": PDF_UNIT_MODEL_VERSION,
                    "document_revision": request.document_revision,
                    **(
                        {"pdf_load_policy": pdf_load_policy}
                        if pdf_load_policy is not None
                        else {}
                    ),
                    **(
                        {"source_size_bytes": request.source_size_bytes}
                        if request.source_size_bytes is not None
                        else {}
                    ),
                    **(
                        {"source_mtime_ns": request.source_mtime_ns}
                        if request.source_mtime_ns is not None
                        else {}
                    ),
                },
            }
        )
    return request.item_id, entries


def _build_pdf_unit_index_entries(
    item: SourceItem,
    filename: str,
) -> tuple[str, list[dict[str, Any]]]:
    return _build_pdf_unit_index_entries_from_request(
        _pdf_index_manifest_request(item, filename)
    )


async def _reconcile_indexed_pdf_unit_source_stat(
    db: AsyncSession,
    item: SourceItem,
    *,
    generation: int,
) -> tuple[bool, bool]:
    """Refresh serving stat metadata when indexed PDF bytes are unchanged.

    The structural unit is revision-bound, so a PDF recreated with identical
    bytes does not need PDFium re-indexing. Its size/mtime attestation still has
    to follow the current source path or the serving gate will correctly reject
    the stale unit metadata.
    """

    unit = await db.scalar(
        select(SourceItemUnit)
        .options(source_unit_content_options())
        .where(
            SourceItemUnit.source_item_id == item.id,
            SourceItemUnit.source_type == "pdf",
            SourceItemUnit.unit_index == 0,
            SourceItemUnit.status == "active",
        )
    )
    document_revision = _normalized_pdf_revision(item.checksum)
    if unit is None or document_revision is None:
        return False, False

    detail = dict(unit.detail_json) if isinstance(unit.detail_json, dict) else {}
    try:
        page_count = int(unit.progress_total or detail.get("page_count") or 0)
        unit_model_version = int(detail.get("pdf_unit_model_version") or 0)
    except (TypeError, ValueError):
        return False, False
    if (
        _normalized_pdf_revision(detail.get("document_revision")) != document_revision
        or unit_model_version != PDF_UNIT_MODEL_VERSION
        or unit.source_id != f"pdf:{item.item_id}:0"
        or unit.progress_unit != "page"
        or page_count <= 0
    ):
        return False, False

    item_detail = _detail_dict(item)
    desired_values = {
        "source_size_bytes": (
            int(item.size_bytes) if isinstance(item.size_bytes, int) else None
        ),
        "source_mtime_ns": (
            int(item_detail["source_mtime_ns"])
            if isinstance(item_detail.get("source_mtime_ns"), int)
            else None
        ),
    }
    changed = False
    for key, value in desired_values.items():
        if value is None:
            if key in detail:
                detail.pop(key, None)
                changed = True
        elif detail.get(key) != value:
            detail[key] = value
            changed = True

    if changed:
        unit.detail_json = detail
        unit.indexed_generation = generation
        unit.updated_at = utc_now()
    return True, changed


async def _build_pdf_manifest_in_fresh_process(
    item: SourceItem,
    filename: str,
) -> tuple[str, list[dict[str, Any]]]:
    request = _pdf_index_manifest_request(item, filename)
    return await run_in_fresh_process(
        _build_pdf_unit_index_entries_from_request,
        request,
        timeout_seconds=settings.CONTENT_INDEX_PDF_WORKER_TIMEOUT_SECONDS,
        max_rss_bytes=settings.CONTENT_INDEX_PDF_WORKER_MAX_RSS_BYTES,
    )


def _without_repeated_epub_parse_report(entry: dict[str, Any]) -> dict[str, Any]:
    detail = entry.get("detail_json")
    if not isinstance(detail, dict) or "epub_parse_report" not in detail:
        return entry
    compact = dict(entry)
    compact_detail = dict(detail)
    compact_detail.pop("epub_parse_report", None)
    compact["detail_json"] = compact_detail
    return compact


def _extract_epub_artifact_key(entries: list[dict[str, Any]]) -> str:
    keys = {
        str(detail.get("artifact_key") or "")
        for entry in entries
        if isinstance((detail := entry.get("detail_json")), dict)
    }
    keys.discard("")
    if len(keys) != 1:
        raise RuntimeError("EPUB index candidate must carry one artifact key")
    artifact_key = next(iter(keys))
    if len(artifact_key) != 64 or any(
        char not in "0123456789abcdef" for char in artifact_key
    ):
        raise RuntimeError("EPUB index candidate has an invalid artifact key")
    return artifact_key


def _compact_epub_unit_detail_expression(db: AsyncSession):
    detail_column = SourceItemUnit.detail_json
    bind = db.get_bind()
    if bind.dialect.name == "postgresql":
        compact = cast(detail_column, JSONB).op("-")(
            literal("epub_parse_report", type_=Text)
        )
    elif bind.dialect.name == "sqlite":
        compact = func.json_remove(detail_column, "$.epub_parse_report")
    else:  # pragma: no cover - production and tests use PostgreSQL/SQLite
        compact = detail_column
    return type_coerce(compact, JSON).label("detail_json")


async def _load_active_epub_unit_snapshots(
    db: AsyncSession,
    source_item_id: int,
) -> list[dict[str, Any]]:
    """Load replacement evidence without repeated whole-book diagnostics."""

    rows = (
        await db.execute(
            select(
                SourceItemUnit.source_id,
                SourceItemUnit.source_type,
                SourceItemUnit.unit_index,
                SourceItemUnit.title,
                SourceItemUnit.progress_unit,
                SourceItemUnit.progress_total,
                _compact_epub_unit_detail_expression(db),
            )
            .where(SourceItemUnit.source_item_id == source_item_id)
            .where(SourceItemUnit.source_type == "epub")
            .where(SourceItemUnit.status == "active")
        )
    ).mappings()

    return [
        {
            "source_id": str(row["source_id"] or ""),
            "source_type": str(row["source_type"] or "epub"),
            "unit_index": int(row["unit_index"] or 0),
            "title": str(row["title"] or ""),
            "progress_unit": str(row["progress_unit"] or "sentence"),
            "progress_total": int(row["progress_total"] or 0),
            "detail_json": dict(row["detail_json"] or {}),
        }
        for row in rows
    ]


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


def _artifact_activation_report(
    *,
    old_key: str | None,
    new_key: str,
    old_units: list[dict[str, Any]],
    new_entries: list[dict[str, Any]],
    migration: dict[str, Any] | None,
) -> dict[str, Any]:
    old_by_index = {int(unit.get("unit_index") or 0): unit for unit in old_units}
    new_by_index = {int(unit.get("unit_index") or 0): unit for unit in new_entries}
    old_indexes = set(old_by_index)
    new_indexes = set(new_by_index)

    def identity(unit: dict[str, Any]) -> tuple[Any, ...]:
        detail = unit.get("detail_json")
        if not isinstance(detail, dict):
            detail = unit
        return (
            unit.get("source_id"),
            unit.get("progress_unit"),
            int(unit.get("progress_total") or 0),
            detail.get("sentence_anchor_digest"),
            detail.get("document_spans"),
        )

    changed = sorted(
        index
        for index in old_indexes & new_indexes
        if identity(old_by_index[index]) != identity(new_by_index[index])
    )
    return {
        "old_artifact_key": old_key,
        "new_artifact_key": new_key,
        "result": "activated",
        "old_unit_count": len(old_units),
        "new_unit_count": len(new_entries),
        "added_unit_indexes": sorted(new_indexes - old_indexes),
        "removed_unit_indexes": sorted(old_indexes - new_indexes),
        "changed_unit_indexes": changed,
        "old_sentence_total": sum(
            int(unit.get("progress_total") or 0)
            for unit in old_units
            if unit.get("progress_unit") == "sentence"
        ),
        "new_sentence_total": sum(
            int(unit.get("progress_total") or 0)
            for unit in new_entries
            if unit.get("progress_unit") == "sentence"
        ),
        "reference_migration": migration or {},
    }


def _has_current_terminal_epub_candidate_failure(
    item: SourceItem,
    current_fingerprint: str,
) -> bool:
    if not item.active_epub_artifact_key:
        return False
    detail = _detail_dict(item)
    candidate = detail.get("epub_artifact_candidate")
    if not isinstance(candidate, dict):
        return False
    try:
        migration_policy_version = int(candidate.get("migration_policy_version") or 0)
    except (TypeError, ValueError):
        migration_policy_version = 0
    return (
        candidate.get("status") == "failed"
        and candidate.get("failure_code") == EPUB_CANDIDATE_REFERENCE_MIGRATION_BLOCKED
        and candidate.get("fingerprint") == current_fingerprint
        and migration_policy_version == EPUB_REFERENCE_MIGRATION_POLICY_VERSION
    )


async def _set_epub_candidate_detail(
    db: AsyncSession,
    item: SourceItem,
    *,
    status: str,
    error: str | None = None,
    parse_quality_status: str | None = None,
    parse_report: dict[str, Any] | None = None,
    failure_code: str | None = None,
    fingerprint: str | None = None,
    migration_policy_version: int | None = None,
) -> None:
    """Record candidate work without making an existing active index unreadable."""

    detail = _detail_dict(item)
    candidate: dict[str, Any] = {
        "status": status,
        "updated_at": utc_now().isoformat(),
    }
    if error:
        candidate["error"] = error
    if parse_quality_status:
        candidate["parse_quality_status"] = parse_quality_status
    await attach_parse_report(
        db,
        item,
        candidate,
        parse_report,
        candidate=True,
        operation_key="candidate:" + str(fingerprint or item.checksum or "unknown"),
    )
    if failure_code:
        candidate["failure_code"] = failure_code
    if fingerprint:
        candidate["fingerprint"] = fingerprint
    if migration_policy_version is not None:
        candidate["migration_policy_version"] = migration_policy_version
    detail["epub_artifact_candidate"] = candidate
    item.detail_json = detail
    item.updated_at = utc_now()


async def _set_index_detail(
    db: AsyncSession,
    item: SourceItem,
    *,
    status: str,
    filename: str | None = None,
    book_id: str | None = None,
    pdf_item_id: str | None = None,
    fingerprint: str | None = None,
    error: str | None = None,
    indexed_units: int | None = None,
    epub_parse_quality_status: str | None = None,
    epub_parse_report: dict[str, Any] | None = None,
    managed_parse_report: bool = False,
    pdf_page_count: int | None = None,
) -> None:
    detail = _detail_dict(item)
    detail["index_status"] = status
    detail["indexed_at"] = utc_now().isoformat()
    if filename:
        if _source_format(item) == "pdf":
            detail["filename"] = filename
        else:
            detail["epub_filename"] = filename
    if book_id:
        detail["indexed_epub_book_id"] = book_id
    if pdf_item_id:
        detail["indexed_pdf_item_id"] = pdf_item_id
    if _source_format(item) == "pdf":
        detail["pdf_unit_model_version"] = PDF_UNIT_MODEL_VERSION
        if status == "indexed" and item.checksum:
            detail["indexed_pdf_revision"] = str(item.checksum).strip().lower()
            if pdf_page_count is not None:
                detail["page_count"] = max(int(pdf_page_count), 0)
        else:
            detail.pop("indexed_pdf_revision", None)
        detail.pop("epub_unit_model_version", None)
        detail.pop("epub_artifact_schema_version", None)
        detail.pop("epub_parser_schema_version", None)
        detail.pop("epub_document_schema_version", None)
        detail.pop("epub_index_schema_version", None)
        detail.pop("epub_reference_migration_policy_version", None)
    elif status == "indexed":
        detail["epub_unit_model_version"] = EPUB_UNIT_MODEL_VERSION
        detail["epub_artifact_schema_version"] = EPUB_ARTIFACT_SCHEMA_VERSION
        detail["epub_parser_schema_version"] = EPUB_PARSER_SCHEMA_VERSION
        detail["epub_document_schema_version"] = EPUB_RICH_DOCUMENT_SCHEMA_VERSION
        detail["epub_index_schema_version"] = EPUB_INDEX_SCHEMA_VERSION
        detail["epub_reference_migration_policy_version"] = (
            EPUB_REFERENCE_MIGRATION_POLICY_VERSION
        )
    elif status == "migration_blocked":
        detail["epub_reference_migration_policy_version"] = (
            EPUB_REFERENCE_MIGRATION_POLICY_VERSION
        )
    if fingerprint:
        detail["index_fingerprint"] = fingerprint
    if indexed_units is not None:
        detail["indexed_units"] = indexed_units
    if epub_parse_quality_status:
        detail["epub_parse_quality_status"] = epub_parse_quality_status
    else:
        detail.pop("epub_parse_quality_status", None)
    await attach_parse_report(
        db,
        item,
        detail,
        epub_parse_report,
        revision=item.active_epub_artifact_key,
        managed=managed_parse_report,
    )
    if _source_format(item) != "pdf" and status == "indexed":
        detail["epub_word_count_model_version"] = EPUB_WORD_COUNT_MODEL_VERSION
        evidence = (epub_parse_report or {}).get("language")
        if isinstance(evidence, dict):
            detail.update(language_fields(evidence))
            # Shelf and open-target reads use the compact item capabilities.
            # Republish on replacement, including unsupported -> English.
            modes = dict(item.capabilities_json or {})
            if "sentence_study" in modes:
                modes["sentence_study"] = (
                    "native"
                    if resolve_language_context(
                        detail.get("content_language")
                    ).learning_language
                    else "unsupported"
                )
                item.capabilities_json = modes
    else:
        detail.pop("epub_word_count_model_version", None)
    if error:
        detail["index_error"] = error
    else:
        detail.pop("index_error", None)
    item.detail_json = detail
    item.updated_at = utc_now()


async def activate_managed_epub_index(
    db: AsyncSession,
    *,
    item_id: int,
    candidate: "EpubImportIndex",
    expected_artifact_key: str | None,
    expected_source_checksum: str,
    build_fingerprint: str,
    cover_variants: PreparedCoverVariants | None = None,
    has_cover: bool = False,
) -> None:
    """Target one imported item after bounded preparation, in the caller's TX.

    Commit with its managed publication and current intake inclusion. No source
    scan, parser, sidecar, provider or file-retention work belongs in this phase.
    Reuse the existing learning-reference policy; a failed candidate rolls back
    without replacing the active index/artifact or touching another item's units.
    """
    from app.services.content.core.library_entries import lock_imported_item
    from app.services.content.core.content_publications import ContentPublicationError

    item = await lock_imported_item(db, item_id)
    item = await get_source_item_content(db, item.id)
    if (
        item.item_type != "book"
        or _source_format(item) not in {"epub", *CONVERTIBLE_FORMATS}
        or item.status not in {"active", "processing"}
        or item.checksum != expected_source_checksum
        or item.active_epub_artifact_key != expected_artifact_key
    ):
        raise ContentPublicationError("content.revision_changed")
    entries = list(candidate.entries)
    if not entries or len(entries) > MAX_READING_INDEX_UNITS_PER_ITEM:
        raise ContentPublicationError("content.invalid_publication")
    if _extract_epub_artifact_key(entries) != candidate.artifact_key:
        raise ContentPublicationError("content.invalid_publication")
    old_units = await _load_active_epub_unit_snapshots(db, item.id)
    if expected_artifact_key and {
        str((unit.get("detail_json") or {}).get("artifact_key") or "")
        for unit in old_units
    } != {expected_artifact_key}:
        raise ContentPublicationError("content.revision_changed")
    versions = []
    for unit in old_units:
        parsed = parse_source_id(str(unit.get("source_id") or ""))
        if parsed is None or parsed.source_type != "epub":
            raise ContentPublicationError("content.invalid_publication")
        version = int(parsed.unit_model_version or 1)
        if version > EPUB_UNIT_MODEL_VERSION:
            raise ContentPublicationError("content.invalid_publication")
        versions.append(version)
    migration = None
    if any(version < EPUB_UNIT_MODEL_VERSION for version in versions):
        aliases = merge_epub_unit_alias_payload(
            _detail_dict(item).get(EPUB_UNIT_ALIAS_DETAIL_KEY),
            build_epub_unit_alias_payload(old_units, entries),
        )
        stats = await migrate_epub_unit_references_or_raise(
            db,
            aliases,
            target_sentence_texts={
                str(entry["source_id"]): tuple(texts)
                for entry in entries
                if isinstance(texts := entry.get("_migration_sentence_texts"), list)
            },
        )
        migration = stats.as_dict()
        item.detail_json = {
            **_detail_dict(item),
            EPUB_UNIT_ALIAS_DETAIL_KEY: aliases,
            "epub_unit_reference_migration": migration,
        }
    elif (
        old_units
        and not _has_stale_epub_projection_schema(item)
        and build_epub_unit_identity_signatures(old_units)
        != build_epub_unit_identity_signatures(entries)
    ):
        raise ContentPublicationError("content.unit_map_changed")
    await _write_admitted_managed_epub_index(
        db,
        item=item,
        candidate=candidate,
        old_units=old_units,
        expected_artifact_key=expected_artifact_key,
        build_fingerprint=build_fingerprint,
        cover_variants=cover_variants,
        has_cover=has_cover,
        migration=migration,
    )


async def _write_admitted_managed_epub_index(
    db: AsyncSession,
    *,
    item: SourceItem,
    candidate: "EpubImportIndex",
    old_units: list[dict[str, Any]],
    expected_artifact_key: str | None,
    build_fingerprint: str,
    cover_variants: PreparedCoverVariants | None,
    has_cover: bool,
    migration: dict[str, Any] | None,
) -> None:
    """SQL-only writer after admission, within the same item-locked transaction.

    Not an alternate admission API: the caller must prove current source/index
    identity and safe reference continuity before writing, and commit the typed
    publication with this index. Normal runtime admission remains above.
    """
    from sqlalchemy import update

    entries = list(candidate.entries)
    for entry in entries:
        await upsert_source_item_unit(
            db,
            source_item_id=item.id,
            unit_index=entry["unit_index"],
            payload=entry,
            generation=0,
        )
    await db.execute(
        update(SourceItemUnit)
        .where(
            SourceItemUnit.source_item_id == item.id,
            SourceItemUnit.unit_index.not_in(
                [entry["unit_index"] for entry in entries]
            ),
            SourceItemUnit.status != "inactive",
        )
        .values(status="inactive", updated_at=utc_now())
    )
    detail = _detail_dict(item)
    detail.pop("epub_artifact_candidate", None)
    detail.pop("cover", None)
    if cover_variants is not None:
        detail["cover"] = cover_variants.shelf_metadata()
    item.cover_url = (
        build_local_book_cover_asset_url(item.item_id) if has_cover else None
    )
    detail["epub_artifact_activation"] = _artifact_activation_report(
        old_key=expected_artifact_key,
        new_key=candidate.artifact_key,
        old_units=old_units,
        new_entries=entries,
        migration=migration,
    )
    item.detail_json = detail
    item.active_epub_artifact_key = candidate.artifact_key
    item.status = "active"
    await _set_index_detail(
        db,
        item,
        status="indexed",
        filename=candidate.filename,
        book_id=candidate.source_item_id,
        fingerprint=build_fingerprint,
        indexed_units=len(entries),
        epub_parse_quality_status=candidate.parse_quality_status,
        epub_parse_report=candidate.parse_report,
        managed_parse_report=True,
    )
    record_managed_build_policy(item, kind="epub")
    await db.flush()


_INDEX_CONTROL_FIELDS = (
    "index_fingerprint",
    "indexed_units",
    "epub_word_count_model_version",
    "epub_reference_migration_policy_version",
    "ingest_origin",
    "upload_asset_sha256",
)
_CANDIDATE_CONTROL_FIELDS = (
    "status",
    "failure_code",
    "fingerprint",
    "migration_policy_version",
)


def _scannable_reading_item(item: SourceItem, detail: dict[str, Any]) -> bool:
    local_book_id = detail.get("local_book_id")
    source_format = detail.get("source_format")
    if (
        not (
            isinstance(local_book_id, str)
            and local_book_id.strip()
            and isinstance(source_format, str)
            and source_format.strip()
            and source_format.strip().lower() != "plain_text"
        )
        or detail.get("storage_mode") == "managed"
    ):
        return False
    if item.status == "active":
        return True
    digest = detail.get("upload_asset_sha256")
    return bool(
        item.status == "processing"
        and detail.get("ingest_origin") == "user_upload"
        and isinstance(digest, str)
        and len(digest.strip()) == 64
        and all(char in "0123456789abcdef" for char in digest.strip().lower())
    )


def _metadata_skip_reason(
    item: SourceItem, detail: dict[str, Any], *, force_candidate_retry: bool
) -> str | None:
    """Read-only preflight; a payload merge is never made from these controls."""
    if str(detail.get("source_format") or "").lower() == "pdf":
        # PDF stat reconciliation can update the target unit's authoritative
        # locator metadata; it is handled by the normal target-only path below.
        return None
    filename = next(
        (
            value.strip()
            for key in ("epub_filename", "filename")
            if isinstance(value := detail.get(key), str) and value.strip()
        ),
        None,
    )
    if filename is None and (
        item.item_id.endswith(".epub") or item.item_id.startswith("local-cache/")
    ):
        filename = item.item_id
    if not filename:
        if detail.get("index_status") == "failed":
            stored = detail.get("index_fingerprint")
            if (
                not isinstance(stored, str) and item.checksum is None
            ) or stored == _fingerprint_from_metadata(
                item, "local-materialization", detail
            ):
                return "previous_conversion_failed"
        return None
    current = _fingerprint_from_metadata(item, filename, detail)
    candidate = detail["epub_artifact_candidate"]
    if not force_candidate_retry and item.active_epub_artifact_key:
        try:
            policy = int(candidate.get("migration_policy_version") or 0)
        except (TypeError, ValueError):
            policy = 0
        if (
            candidate.get("status") == "failed"
            and candidate.get("failure_code")
            == EPUB_CANDIDATE_REFERENCE_MIGRATION_BLOCKED
            and candidate.get("fingerprint") == current
            and policy == EPUB_REFERENCE_MIGRATION_POLICY_VERSION
        ):
            return "candidate_migration_blocked"
    if detail.get("index_fingerprint") != current:
        # The existing size-healing case writes a merged fingerprint. Load the
        # target payload rather than replacing it with the partial controls.
        return None
    status = detail.get("index_status")
    if status == "migration_blocked":
        try:
            policy = int(detail.get("epub_reference_migration_policy_version") or 0)
        except (TypeError, ValueError):
            policy = 0
        if policy == EPUB_REFERENCE_MIGRATION_POLICY_VERSION:
            return "migration_blocked"
    elif status == "indexed" and item.active_epub_artifact_key:
        try:
            version = int(detail.get("epub_word_count_model_version"))
        except (TypeError, ValueError):
            return None
        if version >= EPUB_WORD_COUNT_MODEL_VERSION:
            return "already_indexed"
    elif status == "too_many_units":
        try:
            indexed_units = int(detail.get("indexed_units") or 0)
        except (TypeError, ValueError):
            indexed_units = 0
        if indexed_units > MAX_READING_INDEX_UNITS_PER_ITEM:
            return "previously_too_large"
    return None


async def index_reading_content(
    db: AsyncSession,
    *,
    generation: int,
    commit_progress: bool = False,
    force_candidate_retry: bool = False,
) -> dict[str, Any]:
    await db.flush()
    logger.info("Reading index source refresh starting: generation=%s", generation)
    refreshed_source_items = await refresh_builtin_reading_source_items(db)
    if refreshed_source_items:
        await _persist_index_progress(db, commit=commit_progress)
    logger.info(
        "Reading index source refresh complete: generation=%s changed=%s",
        generation,
        refreshed_source_items,
    )
    rows = await db.execute(
        select(
            SourceItem,
            ContentSource,
            *(
                SourceItem.detail_json[key].label(f"control__{key}")
                for key in _INDEX_CONTROL_FIELDS
            ),
            *(
                SourceItem.detail_json["epub_artifact_candidate"][key].label(
                    f"candidate__{key}"
                )
                for key in _CANDIDATE_CONTROL_FIELDS
            ),
        )
        .options(
            Load(ContentSource).load_only(
                ContentSource.id,
                ContentSource.source_id,
                ContentSource.source_type,
                ContentSource.status,
            )
        )
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.status == "active")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status.in_(("active", "processing")))
    )
    items = []
    for row in rows.mappings():
        item, source = row[SourceItem], row[ContentSource]
        controls = {
            **item.catalog_metadata_json,
            **{key: row[f"control__{key}"] for key in _INDEX_CONTROL_FIELDS},
            "epub_artifact_candidate": {
                key: row[f"candidate__{key}"] for key in _CANDIDATE_CONTROL_FIELDS
            },
        }
        if _scannable_reading_item(item, controls):
            items.append((item, source, controls))
    cleanup_source_item_ids: list[int] = []
    stats = {
        "items": len(items),
        "indexed_items": 0,
        "indexed_units": 0,
        "skipped": 0,
        "failed": 0,
        "too_many_units": 0,
        "refreshed_source_items": refreshed_source_items,
        **EpubAccessSidecarBackfillSummary().as_stats(),
    }
    logger.info(
        "Reading index scan prepared: generation=%s items=%s refreshed_source_items=%s",
        generation,
        len(items),
        refreshed_source_items,
    )

    total_items = len(items)
    await _update_runtime_progress(
        db,
        generation=generation,
        stats=stats,
        phase="prepared",
        processed_items=0,
        total_items=total_items,
    )
    await _persist_index_progress(db, commit=commit_progress)
    skip_reasons: dict[str, int] = {}

    def record_skip(reason: str) -> None:
        stats["skipped"] += 1
        skip_reasons[reason] = skip_reasons.get(reason, 0) + 1

    for index, (item, source, controls) in enumerate(items, start=1):
        skip_reason = _metadata_skip_reason(
            item, controls, force_candidate_retry=force_candidate_retry
        )
        if skip_reason is not None:
            record_skip(skip_reason)
            if skip_reason in {"candidate_migration_blocked", "migration_blocked"}:
                stats["failed"] += 1
            elif skip_reason == "previously_too_large":
                stats["too_many_units"] += 1
            continue
        # Only admitted targets that need work hydrate authoritative metadata.
        # Unchanged books never transfer their alias graph or resource payload.
        item = await get_source_item_content(db, item.id)
        is_pdf = _is_pdf_item(item)
        filename = (
            _resolve_pdf_filename(item) if is_pdf else _resolve_epub_filename(item)
        )
        if (
            not filename
            and source.source_id == BUILTIN_READING_SOURCE_ID
            and _should_materialize_local_epub(item)
            and not _has_failed_local_materialization(item)
        ):
            await _set_index_detail(db, item, status="indexing")
            await _update_runtime_progress(
                db,
                generation=generation,
                stats=stats,
                phase="materializing",
                processed_items=index - 1,
                total_items=total_items,
                current_item=_runtime_item_payload(item, source),
            )
            await _persist_index_progress(db, commit=commit_progress)
            try:
                logger.info(
                    "Reading index materializing local book: generation=%s item_id=%s title=%s",
                    generation,
                    item.item_id,
                    item.title,
                )
                filename = await materialize_local_book_epub(
                    db=db,
                    item=item,
                    commit=False,
                )
            except ValueError as exc:
                logger.warning(
                    "Reading index materialization failed: generation=%s item_id=%s title=%s error=%s",
                    generation,
                    item.item_id,
                    item.title,
                    exc,
                )
                await _set_index_detail(
                    db,
                    item,
                    status="failed",
                    fingerprint=_materialization_fingerprint(item),
                    error=str(exc),
                )
                cleanup_source_item_ids.append(item.id)
                stats["failed"] += 1
                await _persist_index_progress(db, commit=commit_progress)
                continue

        if not filename:
            if (
                source.source_id == BUILTIN_READING_SOURCE_ID
                and _has_failed_local_materialization(item)
            ):
                record_skip("previous_conversion_failed")
                continue
            await _set_index_detail(db, item, status="pending_materialization")
            cleanup_source_item_ids.append(item.id)
            record_skip(_skip_reason_for_missing_filename(item, source))
            await _persist_index_progress(db, commit=commit_progress)
            continue

        current_fingerprint = _fingerprint(item, filename)
        if not force_candidate_retry and _has_current_terminal_epub_candidate_failure(
            item,
            current_fingerprint,
        ):
            record_skip("candidate_migration_blocked")
            stats["failed"] += 1
            continue
        if _has_current_terminal_index_status(item, filename, "migration_blocked"):
            record_skip("migration_blocked")
            stats["failed"] += 1
            continue
        if _has_current_terminal_index_status(item, filename, "indexed"):
            if is_pdf:
                (
                    current_unit,
                    stat_changed,
                ) = await _reconcile_indexed_pdf_unit_source_stat(
                    db,
                    item,
                    generation=generation,
                )
                if current_unit:
                    record_skip("already_indexed")
                    if stat_changed:
                        await _persist_index_progress(db, commit=commit_progress)
                    continue
                logger.info(
                    "Reading index rebuilding PDF with missing or stale active unit: "
                    "generation=%s item_id=%s filename=%s",
                    generation,
                    item.item_id,
                    filename,
                )
            elif not item.active_epub_artifact_key:
                logger.info(
                    "Reading index backfilling missing active EPUB artifact: "
                    "generation=%s item_id=%s title=%s filename=%s",
                    generation,
                    item.item_id,
                    item.title,
                    filename,
                )
            else:
                word_count_version = _epub_word_count_model_version(item)
                if word_count_version is not None:
                    if word_count_version >= EPUB_WORD_COUNT_MODEL_VERSION:
                        record_skip("already_indexed")
                        continue
                    logger.info(
                        "Reading index rebuilding EPUB units for stale word count model: generation=%s item_id=%s title=%s filename=%s version=%s current_version=%s",
                        generation,
                        item.item_id,
                        item.title,
                        filename,
                        word_count_version,
                        EPUB_WORD_COUNT_MODEL_VERSION,
                    )
                elif await _indexed_epub_units_missing_word_count(db, item):
                    logger.info(
                        "Reading index rebuilding EPUB units missing word counts: generation=%s item_id=%s title=%s filename=%s",
                        generation,
                        item.item_id,
                        item.title,
                        filename,
                    )
                else:
                    _mark_epub_word_count_model_current(item)
                    record_skip("already_indexed")
                    await _persist_index_progress(db, commit=commit_progress)
                    continue
        if _has_current_terminal_index_status(item, filename, "too_many_units"):
            if _too_many_units_still_exceeds_current_limit(item):
                record_skip("previously_too_large")
                stats["too_many_units"] += 1
                continue
            logger.info(
                "Reading index retrying previously oversized EPUB within current "
                "limit: generation=%s item_id=%s title=%s filename=%s "
                "indexed_units=%s limit=%s",
                generation,
                item.item_id,
                item.title,
                filename,
                _detail_dict(item).get("indexed_units"),
                MAX_READING_INDEX_UNITS_PER_ITEM,
            )
        logger.info(
            "Reading index progress: generation=%s processed=%s/%s item_id=%s title=%s source_id=%s",
            generation,
            index,
            total_items,
            item.item_id,
            item.title,
            source.source_id,
        )
        cleanup_source_item_ids.append(item.id)

        def preserve_existing_epub_after_candidate_failure() -> None:
            if is_pdf:
                return
            try:
                cleanup_source_item_ids.remove(item.id)
            except ValueError:
                pass

        if item.active_epub_artifact_key:
            await _set_epub_candidate_detail(db, item, status="building")
        else:
            await _set_index_detail(
                db,
                item,
                status="indexing",
                filename=filename,
                fingerprint=current_fingerprint,
            )
        await _update_runtime_progress(
            db,
            generation=generation,
            stats=stats,
            phase="building_units",
            processed_items=index - 1,
            total_items=total_items,
            current_item=_runtime_item_payload(item, source, filename=filename),
        )
        await _persist_index_progress(db, commit=commit_progress)

        epub_candidate: EpubIndexCandidate | None = None
        try:
            if is_pdf:
                logger.info(
                    "Reading index building PDF unit: generation=%s item_id=%s title=%s filename=%s",
                    generation,
                    item.item_id,
                    item.title,
                    filename,
                )
                book_id, entries = await _build_pdf_manifest_in_fresh_process(
                    item,
                    filename,
                )
            else:
                logger.info(
                    "Reading index building EPUB units: generation=%s item_id=%s title=%s filename=%s",
                    generation,
                    item.item_id,
                    item.title,
                    filename,
                )
                epub_candidate = await _build_epub_candidate_in_fresh_process(filename)
                book_id = epub_candidate.source_item_id
                entries = [
                    _without_repeated_epub_parse_report(entry)
                    for entry in epub_candidate.entries
                ]
        except Exception as exc:
            logger.warning(
                "Reading index unit build failed: generation=%s item_id=%s title=%s filename=%s error=%s",
                generation,
                item.item_id,
                item.title,
                filename,
                exc,
            )
            preserve_existing_epub_after_candidate_failure()
            worker_limited = isinstance(exc, FreshProcessLimitError)
            if item.active_epub_artifact_key:
                await _set_epub_candidate_detail(
                    db,
                    item,
                    status="failed",
                    error=str(exc),
                    failure_code=(
                        EPUB_CANDIDATE_WORKER_LIMIT_EXCEEDED if worker_limited else None
                    ),
                )
            else:
                await _set_index_detail(
                    db, item, status="failed", filename=filename, error=str(exc)
                )
            if worker_limited:
                stats["worker_limited"] = int(stats.get("worker_limited") or 0) + 1
            stats["failed"] += 1
            await _persist_index_progress(db, commit=commit_progress)
            continue

        if epub_candidate is not None and not entries:
            error = _zero_indexable_candidate_error(epub_candidate)
            logger.warning(
                "Reading index EPUB candidate rejected: generation=%s item_id=%s title=%s filename=%s error=%s",
                generation,
                item.item_id,
                item.title,
                filename,
                error,
            )
            preserve_existing_epub_after_candidate_failure()
            parse_report = dict(epub_candidate.parse_report)
            if item.active_epub_artifact_key:
                await _set_epub_candidate_detail(
                    db,
                    item,
                    status="failed",
                    error=error,
                    parse_quality_status=epub_candidate.parse_quality_status,
                    parse_report=parse_report,
                )
            else:
                await _set_index_detail(
                    db,
                    item,
                    status="failed",
                    filename=filename,
                    fingerprint=current_fingerprint,
                    error=error,
                    indexed_units=0,
                    epub_parse_quality_status=epub_candidate.parse_quality_status,
                    epub_parse_report=parse_report,
                )
            stats["failed"] += 1
            await _persist_index_progress(db, commit=commit_progress)
            continue

        if epub_candidate is not None:
            parse_quality_status = epub_candidate.parse_quality_status
            parse_report = dict(epub_candidate.parse_report)
        else:
            parse_quality_status, parse_report = _extract_epub_parse_detail(entries)

        if len(entries) > MAX_READING_INDEX_UNITS_PER_ITEM:
            error = (
                f"{len(entries)} units exceeds limit {MAX_READING_INDEX_UNITS_PER_ITEM}"
            )
            logger.warning(
                "Reading index skipped oversized EPUB units: generation=%s item_id=%s title=%s filename=%s %s",
                generation,
                item.item_id,
                item.title,
                filename,
                error,
            )
            preserve_existing_epub_after_candidate_failure()
            if item.active_epub_artifact_key:
                await _set_epub_candidate_detail(
                    db,
                    item,
                    status="failed",
                    error=error,
                    parse_quality_status=parse_quality_status,
                    parse_report=parse_report,
                )
            else:
                await _set_index_detail(
                    db,
                    item,
                    status="too_many_units",
                    filename=filename,
                    fingerprint=current_fingerprint,
                    error=error,
                    indexed_units=len(entries),
                    epub_parse_quality_status=parse_quality_status,
                    epub_parse_report=parse_report,
                )
            record_skip("too_many_units")
            stats["too_many_units"] += 1
            await _persist_index_progress(db, commit=commit_progress)
            continue

        candidate_artifact_key: str | None = None
        if not is_pdf:
            try:
                candidate_artifact_key = _extract_epub_artifact_key(entries)
                if parse_quality_status == "failed":
                    raise RuntimeError("EPUB candidate parse quality is failed")
            except RuntimeError as exc:
                preserve_existing_epub_after_candidate_failure()
                if item.active_epub_artifact_key:
                    await _set_epub_candidate_detail(
                        db,
                        item,
                        status="failed",
                        error=str(exc),
                        parse_quality_status=parse_quality_status,
                        parse_report=parse_report,
                    )
                else:
                    await _set_index_detail(
                        db,
                        item,
                        status="failed",
                        filename=filename,
                        error=str(exc),
                        epub_parse_quality_status=parse_quality_status,
                        epub_parse_report=parse_report,
                    )
                stats["failed"] += 1
                await _persist_index_progress(db, commit=commit_progress)
                continue

        alias_payload: dict[str, Any] | None = None
        old_units: list[dict[str, Any]] = []
        if not is_pdf:
            # Candidate parsing is finished. Take the publication guard before
            # reading old units or migrating progress, and refresh the ORM row
            # that may have been loaded before the provider/worker wait.
            await db.flush()
            locked_item = await lock_content_publication(db, item.id)
            if locked_item is not None:
                locked_item = await get_source_item_content(db, locked_item.id)
            publication_allowed = bool(
                locked_item is not None
                and (
                    locked_item.status == "active"
                    or (
                        locked_item.status == "processing"
                        and is_managed_upload_reading_book(locked_item)
                    )
                )
            )
            if not publication_allowed:
                raise RuntimeError("Reading item retired before EPUB publication")
            assert locked_item is not None
            item = locked_item
        old_artifact_key = item.active_epub_artifact_key
        if not is_pdf:
            old_units = await _load_active_epub_unit_snapshots(db, item.id)
            if old_artifact_key:
                old_index_keys = {
                    str((unit.get("detail_json") or {}).get("artifact_key") or "")
                    for unit in old_units
                }
                if old_index_keys != {old_artifact_key}:
                    raise RuntimeError(
                        "Active EPUB index rows do not match the active artifact key: "
                        f"item_id={item.item_id} active_key={old_artifact_key} "
                        f"index_keys={sorted(old_index_keys)}"
                    )
            old_unit_versions: list[int] = []
            for unit in old_units:
                parsed = parse_source_id(str(unit.get("source_id") or ""))
                if parsed is None or parsed.source_type != "epub":
                    raise RuntimeError("Active EPUB unit has an invalid source_id")
                version = int(parsed.unit_model_version or 1)
                if version > EPUB_UNIT_MODEL_VERSION:
                    raise RuntimeError(
                        "Active EPUB unit uses a newer model version than this runtime"
                    )
                old_unit_versions.append(version)
            has_legacy_units = any(
                version < EPUB_UNIT_MODEL_VERSION for version in old_unit_versions
            )
            if has_legacy_units:
                alias_payload = build_epub_unit_alias_payload(old_units, entries)
            elif (
                old_units
                and not _has_stale_epub_projection_schema(item)
                and build_epub_unit_identity_signatures(old_units)
                != build_epub_unit_identity_signatures(entries)
            ):
                raise RuntimeError(
                    "EPUB unit identity changed without a model version bump"
                )

        migration_payload: dict[str, Any] | None = None
        if alias_payload is not None:
            detail = _detail_dict(item)
            merged_aliases = merge_epub_unit_alias_payload(
                detail.get(EPUB_UNIT_ALIAS_DETAIL_KEY),
                alias_payload,
            )
            target_sentence_texts = {
                str(entry["source_id"]): tuple(sentence_texts)
                for entry in entries
                if isinstance(
                    sentence_texts := entry.get("_migration_sentence_texts"),
                    list,
                )
            }
            try:
                async with db.begin_nested():
                    migration_stats = await migrate_epub_unit_references_or_raise(
                        db,
                        merged_aliases,
                        target_sentence_texts=target_sentence_texts,
                    )
            except EpubReviewReferenceMigrationError as exc:
                preserve_existing_epub_after_candidate_failure()
                if old_artifact_key:
                    await _set_epub_candidate_detail(
                        db,
                        item,
                        status="failed",
                        error=str(exc),
                        parse_quality_status=parse_quality_status,
                        parse_report=parse_report,
                        failure_code=EPUB_CANDIDATE_REFERENCE_MIGRATION_BLOCKED,
                        fingerprint=current_fingerprint,
                        migration_policy_version=(
                            EPUB_REFERENCE_MIGRATION_POLICY_VERSION
                        ),
                    )
                    log_message = (
                        "Reading index rejected unsafe EPUB replacement migration; "
                        "active artifact preserved: generation=%s item_id=%s "
                        "title=%s filename=%s quality=%s useful_units=%s error=%s"
                    )
                else:
                    await _set_index_detail(
                        db,
                        item,
                        status="migration_blocked",
                        filename=filename,
                        fingerprint=current_fingerprint,
                        error=str(exc),
                        indexed_units=len(old_units),
                        epub_parse_quality_status=parse_quality_status,
                        epub_parse_report=parse_report,
                    )
                    log_message = (
                        "Reading index quarantined unsafe pre-artifact EPUB migration: "
                        "generation=%s item_id=%s title=%s filename=%s quality=%s "
                        "useful_units=%s error=%s"
                    )
                stats["failed"] += 1
                await _persist_index_progress(db, commit=commit_progress)
                metrics = (
                    parse_report.get("metrics", {})
                    if isinstance(parse_report, dict)
                    else {}
                )
                logger.warning(
                    log_message,
                    generation,
                    item.item_id,
                    item.title,
                    filename,
                    parse_quality_status or "unknown",
                    int(metrics.get("useful_unit_count") or 0),
                    exc,
                )
                continue
            migration_payload = migration_stats.as_dict()
            detail[EPUB_UNIT_ALIAS_DETAIL_KEY] = merged_aliases
            detail["epub_unit_reference_migration"] = migration_payload
            item.detail_json = detail

        for entry in entries:
            await upsert_source_item_unit(
                db,
                source_item_id=item.id,
                unit_index=int(entry["unit_index"]),
                payload=entry,
                generation=generation,
            )
            stats["indexed_units"] += 1
        await cleanup_stale_units(
            db,
            scope="reading",
            source_item_ids=[item.id],
            generation=generation,
        )
        if not is_pdf:
            if candidate_artifact_key is None:
                raise RuntimeError("EPUB activation is missing its candidate key")
            detail = _detail_dict(item)
            detail.pop("epub_artifact_candidate", None)
            detail["epub_artifact_activation"] = _artifact_activation_report(
                old_key=old_artifact_key,
                new_key=candidate_artifact_key,
                old_units=old_units,
                new_entries=entries,
                migration=migration_payload,
            )
            item.detail_json = detail
            if old_artifact_key and old_artifact_key != candidate_artifact_key:
                _retain_epub_artifact_for_grace(old_artifact_key)
            item.active_epub_artifact_key = candidate_artifact_key
            logger.info(
                "Reading index activated EPUB artifact: generation=%s item_id=%s old_key=%s new_key=%s units=%s",
                generation,
                item.item_id,
                old_artifact_key,
                candidate_artifact_key,
                len(entries),
            )
        await _set_index_detail(
            db,
            item,
            status="indexed",
            filename=filename,
            book_id=None if is_pdf else book_id,
            pdf_item_id=book_id if is_pdf else None,
            fingerprint=current_fingerprint,
            indexed_units=len(entries),
            epub_parse_quality_status=parse_quality_status,
            epub_parse_report=parse_report,
            pdf_page_count=(
                int(entries[0].get("progress_total") or 0)
                if is_pdf and entries
                else None
            ),
        )
        stats["indexed_items"] += 1
        await _persist_index_progress(db, commit=commit_progress)
        logger.info(
            "Reading index item indexed: generation=%s processed=%s/%s item_id=%s units=%s stats=%s",
            generation,
            index,
            total_items,
            item.item_id,
            len(entries),
            stats,
        )

    await cleanup_stale_units(
        db,
        scope="reading",
        source_item_ids=cleanup_source_item_ids,
        generation=generation,
    )
    await db.flush()

    active_epub_artifact_keys = {
        artifact_key
        for item, _source, controls in items
        if str(controls.get("source_format") or "").lower() != "pdf"
        and isinstance((artifact_key := item.active_epub_artifact_key), str)
        and artifact_key
    }
    access_summary = EpubAccessSidecarBackfillSummary(
        active=len(active_epub_artifact_keys)
    )
    stats.update(access_summary.as_stats())
    if active_epub_artifact_keys:
        await _update_runtime_progress(
            db,
            generation=generation,
            stats=stats,
            phase="backfilling_access_sidecars",
            processed_items=total_items,
            total_items=total_items,
            current_item={
                "access_sidecars_processed": 0,
                "access_sidecars_total": len(active_epub_artifact_keys),
            },
        )
        await _persist_index_progress(db, commit=commit_progress)

        async def record_access_progress(
            summary: EpubAccessSidecarBackfillSummary,
            artifact_key: str,
        ) -> None:
            stats.update(summary.as_stats())
            await _update_runtime_progress(
                db,
                generation=generation,
                stats=stats,
                phase="backfilling_access_sidecars",
                processed_items=total_items,
                total_items=total_items,
                current_item={
                    "artifact_key": artifact_key,
                    "access_sidecars_processed": summary.processed,
                    "access_sidecars_total": summary.active,
                },
            )
            await _persist_index_progress(db, commit=commit_progress)

        access_summary = await backfill_missing_epub_access_sidecars(
            active_epub_artifact_keys,
            on_progress=record_access_progress,
        )
        stats.update(access_summary.as_stats())

    await _update_runtime_progress(
        db,
        generation=generation,
        stats=stats,
        phase="complete",
        processed_items=total_items,
        total_items=total_items,
    )
    await _persist_index_progress(db, commit=commit_progress)
    if skip_reasons:
        logger.info(
            "Reading index skipped items summary: generation=%s skipped=%s reasons=%s",
            generation,
            stats["skipped"],
            dict(sorted(skip_reasons.items())),
        )
    outcome = "completed_with_failures" if stats["failed"] else "completed"
    logger.info(
        "Reading index scan complete: generation=%s outcome=%s stats=%s",
        generation,
        outcome,
        stats,
    )
    return stats
