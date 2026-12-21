import logging
import hashlib
from app.language_core import resolve_language_context
from app.language_core.material import LANGUAGE_FIELDS
from pathlib import Path
from typing import Any, Dict, List, Set, Tuple
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import PodcastEpisode
from app.services.content.podcast.episode_reads import (
    PodcastEpisodeSummary,
    episode_summary_columns,
    episode_summary_from_row,
)
from app.models.content.source_subscription_schemas import (
    LearningMode,
    ModeCapabilityState,
)
from app.models.orm import ContentProgress, ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.content_service import content_service
from app.services.content.core.pdf_revision_mutation import lock_pdf_source_item
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.reading.local_book_library import (
    CONVERTIBLE_FORMATS,
    LocalBookRecord,
    scan_local_book_library,
)
from app.services.content.reading.local_book_metadata_service import (
    enrich_local_book_metadata,
)
from app.services.content.reading.local_book_cover_service import (
    prepare_local_book_cover,
)
from app.services.content.podcast.podcast_service import podcast_service
from app.services.content.core.resource_paths import content_paths
from app.services.content.library_folders import discover_user_library_folders
from app.services.content_providers.audiobook_provider import AudiobookProvider


logger = logging.getLogger(__name__)

CONTENT_INDEX_DETAIL_KEYS = {
    "index_status",
    "indexed_at",
    "indexed_epub_book_id",
    "indexed_pdf_item_id",
    "indexed_pdf_revision",
    "index_fingerprint",
    "index_error",
    "indexed_units",
    "epub_filename",
    "epub_unit_model_version",
    "epub_artifact_schema_version",
    "epub_parser_schema_version",
    "epub_document_schema_version",
    "epub_index_schema_version",
    *LANGUAGE_FIELDS,
    "epub_word_count_model_version",
    "epub_unit_aliases",
    "epub_unit_reference_migration",
    "epub_parse_quality_status",
    "epub_parse_report_id",
    "epub_parse_warning_count",
    "epub_artifact_candidate",
    "epub_artifact_activation",
    "pdf_unit_model_version",
    "pdf_replacement_policy",
    "page_count",
}

STALE_SOURCE_DETAIL_KEYS = {
    *CONTENT_INDEX_DETAIL_KEYS,
}


def _normalized_sha256_revision(value: object) -> str | None:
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


async def _reset_replaced_pdf_progress(
    db: AsyncSession,
    *,
    item: SourceItem,
    previous_revision: str,
) -> int:
    unit_rows = await db.execute(
        select(SourceItemUnit.source_id).where(
            SourceItemUnit.source_item_id == item.id,
            SourceItemUnit.source_type == "pdf",
        )
    )
    source_ids = set(unit_rows.scalars().all())
    source_ids.add(f"pdf:{item.item_id}:0")
    result = await db.execute(
        delete(ContentProgress).where(
            ContentProgress.source_type == "pdf",
            ContentProgress.source_id.in_(source_ids),
            ContentProgress.document_revision == previous_revision,
        )
    )
    return int(result.rowcount or 0)


def _preserve_content_index_detail(
    payload_detail: Dict[str, Any],
    existing_detail: Any,
) -> Dict[str, Any]:
    if not isinstance(existing_detail, dict):
        return payload_detail

    merged = dict(payload_detail)
    for key in CONTENT_INDEX_DETAIL_KEYS:
        if key in existing_detail:
            merged[key] = existing_detail[key]
    return merged


def _clear_stale_source_detail(payload_detail: Dict[str, Any]) -> Dict[str, Any]:
    cleared = dict(payload_detail)
    for key in STALE_SOURCE_DETAIL_KEYS:
        cleared.pop(key, None)
    cleared["index_status"] = "discovered"
    return cleared


def _local_source_identity_changed(
    existing: SourceItem,
    *,
    payload_detail: Dict[str, Any],
    checksum: str | None,
    size_bytes: int | None,
) -> bool:
    if existing.checksum != checksum:
        return True
    if existing.size_bytes != size_bytes:
        # Legacy local-source rows may not have size_bytes even though they
        # already carry a stable checksum. Do not invalidate their indexed
        # units just because newer scans can report the size.
        if existing.size_bytes is not None or not existing.checksum:
            return True
    existing_detail = (
        existing.detail_json if isinstance(existing.detail_json, dict) else {}
    )
    for key in ("local_book_id", "source_format"):
        if existing_detail.get(key) != payload_detail.get(key):
            return True
    existing_rel_path = existing_detail.get("library_rel_path")
    payload_rel_path = payload_detail.get("library_rel_path")
    if existing_rel_path != payload_rel_path:
        legacy_rel_path = _legacy_library_relative_path(existing_detail)
        if legacy_rel_path != payload_rel_path:
            return True
    return False


def _entry_source_mtime_ns(detail: Dict[str, Any]) -> int | None:
    raw = detail.get("source_mtime_ns")
    if isinstance(raw, int):
        return raw
    if isinstance(raw, str):
        try:
            return int(raw)
        except ValueError:
            return None
    return None


def _entry_private_path(entry: Dict[str, Any]) -> Path | None:
    raw = entry.get("_primary_path")
    if not isinstance(raw, str) or not raw.strip():
        return None
    return Path(raw)


def _can_reuse_existing_checksum(
    existing: SourceItem | None,
    *,
    detail: Dict[str, Any],
    size_bytes: int | None,
) -> bool:
    if existing is None or not existing.checksum:
        return False
    existing_detail = (
        existing.detail_json if isinstance(existing.detail_json, dict) else {}
    )
    next_mtime_ns = _entry_source_mtime_ns(detail)
    existing_mtime_ns = _entry_source_mtime_ns(existing_detail)
    return (
        next_mtime_ns is not None
        and existing_mtime_ns is not None
        and next_mtime_ns == existing_mtime_ns
        and existing.size_bytes == size_bytes
    )


def _resolve_local_entry_checksum(
    entry: Dict[str, Any],
    existing: SourceItem | None,
    *,
    detail: Dict[str, Any],
    size_bytes: int | None,
    resource_checksum: str | None = None,
) -> str | None:
    if resource_checksum:
        return resource_checksum
    raw_checksum = entry.get("checksum")
    if isinstance(raw_checksum, str) and raw_checksum:
        return raw_checksum
    if str(detail.get("source_format") or "").lower() != "pdf" and (
        _can_reuse_existing_checksum(
            existing,
            detail=detail,
            size_bytes=size_bytes,
        )
    ):
        return existing.checksum if existing else None
    path = _entry_private_path(entry)
    if path is None:
        return None
    return _path_checksum(path)


def _legacy_library_relative_path(detail: Dict[str, Any]) -> str | None:
    source_path_raw = detail.get("source_path")
    if not isinstance(source_path_raw, str) or not source_path_raw.strip():
        return None
    library_root = getattr(content_paths, "library", None)
    if library_root is None:
        return None
    root = Path(library_root).expanduser().resolve()
    try:
        relative = Path(source_path_raw).expanduser().resolve().relative_to(root)
    except (OSError, ValueError):
        return None
    return "/".join(relative.parts)


def _podcast_mode_capabilities() -> Dict[str, str]:
    return {
        LearningMode.PODCAST_NORMAL.value: ModeCapabilityState.NATIVE.value,
        LearningMode.PODCAST_INTENSIVE.value: ModeCapabilityState.DERIVABLE.value,
        LearningMode.READING.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_CASUAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_TIMELINE.value: ModeCapabilityState.UNSUPPORTED.value,
    }


def _reading_mode_capabilities() -> Dict[str, str]:
    return {
        LearningMode.READING.value: ModeCapabilityState.NATIVE.value,
        LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.DERIVABLE.value,
        LearningMode.PODCAST_NORMAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.PODCAST_INTENSIVE.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_CASUAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_TIMELINE.value: ModeCapabilityState.UNSUPPORTED.value,
    }


def _local_book_mode_capabilities(record: LocalBookRecord) -> Dict[str, str]:
    capabilities = _reading_mode_capabilities()
    if record.primary_format == "epub":
        return capabilities
    if record.primary_format == "pdf":
        capabilities[LearningMode.READING.value] = ModeCapabilityState.NATIVE.value
        capabilities[LearningMode.SENTENCE_STUDY.value] = (
            ModeCapabilityState.UNSUPPORTED.value
        )
        return capabilities
    if record.primary_format in CONVERTIBLE_FORMATS:
        capabilities[LearningMode.READING.value] = ModeCapabilityState.DERIVABLE.value
        capabilities[LearningMode.SENTENCE_STUDY.value] = (
            ModeCapabilityState.DERIVABLE.value
        )
        return capabilities
    capabilities[LearningMode.READING.value] = ModeCapabilityState.UNSUPPORTED.value
    capabilities[LearningMode.SENTENCE_STUDY.value] = (
        ModeCapabilityState.UNSUPPORTED.value
    )
    return capabilities


def _local_book_mode_capabilities_for_metadata(
    record: LocalBookRecord,
    metadata_status: str,
    epub_filename: str | None,
) -> Dict[str, str]:
    capabilities = _local_book_mode_capabilities(record)
    if record.primary_format == "pdf":
        return capabilities
    if record.primary_format not in CONVERTIBLE_FORMATS:
        return capabilities

    if epub_filename:
        capabilities[LearningMode.READING.value] = ModeCapabilityState.NATIVE.value
        capabilities[LearningMode.SENTENCE_STUDY.value] = (
            ModeCapabilityState.NATIVE.value
        )
    elif metadata_status in {"needs_tool", "failed"}:
        capabilities[LearningMode.READING.value] = ModeCapabilityState.UNSUPPORTED.value
        capabilities[LearningMode.SENTENCE_STUDY.value] = (
            ModeCapabilityState.UNSUPPORTED.value
        )
    return capabilities


def _local_book_size_bytes(record: LocalBookRecord) -> int | None:
    if record.primary_path is None:
        return None
    for book_format in record.formats:
        if book_format.path == record.primary_path:
            return book_format.size_bytes
    return None


def _local_book_checksum(record: LocalBookRecord) -> str | None:
    if record.primary_path is None or not record.primary_path.is_file():
        return None
    return _path_checksum(record.primary_path)


def _path_checksum(path: Path) -> str | None:
    if not path.is_file():
        return None
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return f"sha256:{digest.hexdigest()}"


def _local_book_mtime_ns(record: LocalBookRecord) -> int | None:
    if record.primary_path is None:
        return None
    try:
        return record.primary_path.stat().st_mtime_ns
    except OSError:
        return None


def _is_managed_upload_detail(detail: Any) -> bool:
    if not isinstance(detail, dict):
        return False
    digest = str(detail.get("upload_asset_sha256") or "").strip().lower()
    return (
        detail.get("ingest_origin") == "user_upload"
        and len(digest) == 64
        and all(character in "0123456789abcdef" for character in digest)
    )


def _managed_upload_refresh_status(
    existing: SourceItem | None,
    *,
    existing_detail: dict[str, Any],
    source_identity_changed: bool,
) -> str:
    if existing is None or source_identity_changed:
        return "processing"
    if not _is_managed_upload_detail(existing_detail):
        return "processing"
    if existing.status in {"active", "processing", "failed", "inactive"}:
        return existing.status
    return "processing"


def _local_book_summary(record: LocalBookRecord) -> str:
    if record.primary_format == "epub":
        return "Local EPUB resource"
    if record.primary_format in CONVERTIBLE_FORMATS:
        return (
            f"Local {record.primary_format.upper()} resource. "
            "Conversion to EPUB is required before reading."
        )
    if record.primary_format == "pdf":
        return "Local PDF resource"
    return "Local book resource"


def _local_book_entry(
    record: LocalBookRecord,
    *,
    compute_checksum: bool = True,
    include_private_path: bool = False,
    existing_cover_metadata: dict[str, Any] | None = None,
) -> Dict[str, Any]:
    metadata = enrich_local_book_metadata(
        record,
        converted_epub_dir=content_paths.converted_epub_cache,
        converter_binary=settings.EBOOK_CONVERT_BINARY,
        timeout_seconds=settings.EBOOK_CONVERT_TIMEOUT_SECONDS,
        allow_conversion=False,
    )
    detail: Dict[str, Any] = {
        "book_id": record.id,
        "local_book_id": record.id,
        "source_format": record.primary_format,
        "detected_format": record.primary_format,
        "detected_kind": "reading",
        "classification_origin": "extension",
        "classification_confidence": "high",
        "status": record.status,
        "author": record.author,
        "lang": record.language,
        "filename": None,
        "metadata_status": metadata.metadata_status,
        "metadata_message": metadata.metadata_message,
    }
    if record.ingest_origin and record.upload_asset_sha256:
        detail["ingest_origin"] = record.ingest_origin
        detail["upload_asset_sha256"] = record.upload_asset_sha256
    if metadata.epub_filename:
        detail["epub_filename"] = metadata.epub_filename
    if record.library_root_kind:
        detail["library_root_kind"] = record.library_root_kind
    if record.library_folder_key:
        detail["library_folder_key"] = record.library_folder_key
    library_rel_path = record.library_rel_path or _library_relative_path(
        record.primary_path
    )
    if library_rel_path:
        detail["library_rel_path"] = library_rel_path
        if record.primary_format == "pdf":
            detail["filename"] = library_rel_path.removeprefix("books/")
    elif record.primary_format == "pdf" and record.primary_path is not None:
        detail["filename"] = record.primary_path.name
    if record.original_parent_dirs:
        detail["original_parent_dirs"] = list(record.original_parent_dirs)
    prepared_cover = None
    if metadata.cover_url:
        prepared_cover = prepare_local_book_cover(
            record,
            existing_metadata=existing_cover_metadata,
            detected_cover_url=metadata.cover_url,
        )
    if prepared_cover and prepared_cover.metadata:
        detail["cover"] = prepared_cover.metadata
    mtime_ns = _local_book_mtime_ns(record)
    if mtime_ns is not None:
        detail["source_mtime_ns"] = mtime_ns
    checksum = _local_book_checksum(record) if compute_checksum else None
    if checksum:
        detail["source_checksum"] = checksum
    entry = {
        "item_id": record.id,
        "item_type": "book",
        "title": record.title,
        "cover_url": prepared_cover.cover_url if prepared_cover else None,
        "summary": _local_book_summary(record),
        "author": record.author,
        "lang": record.language,
        "resources": {"native": []},
        "mode_capabilities": _local_book_mode_capabilities_for_metadata(
            record,
            metadata.metadata_status,
            metadata.epub_filename,
        ),
        "size_bytes": _local_book_size_bytes(record),
        "checksum": checksum,
        "book_id": record.id,
        "filename": detail["filename"],
        "detail_json": detail,
    }
    if include_private_path and record.primary_path is not None:
        entry["_primary_path"] = str(record.primary_path)
    return entry


def _library_relative_path(path: Path | None) -> str | None:
    if path is None:
        return None
    library_root = getattr(content_paths, "library", None)
    if library_root is None:
        return None
    root = Path(library_root).expanduser().resolve()
    try:
        relative = path.resolve().relative_to(root)
    except (OSError, ValueError):
        return None
    return "/".join(relative.parts)


def _local_book_entries(
    root,
    *,
    compute_checksum: bool = True,
    include_private_path: bool = False,
    existing_cover_metadata: dict[str, dict[str, Any]] | None = None,
) -> List[Dict[str, Any]]:
    cover_metadata_by_item_id = existing_cover_metadata or {}
    return [
        _local_book_entry(
            record,
            compute_checksum=compute_checksum,
            include_private_path=include_private_path,
            existing_cover_metadata=cover_metadata_by_item_id.get(record.id),
        )
        for record in scan_local_book_library(root)
    ]


def _local_book_entries_for_builtin_library(
    existing_cover_metadata: dict[str, dict[str, Any]] | None = None,
    *,
    compute_checksum: bool = False,
) -> List[Dict[str, Any]]:
    cover_metadata_by_item_id = existing_cover_metadata or {}
    entries = _local_book_entries(
        content_paths.local_books,
        compute_checksum=compute_checksum,
        include_private_path=True,
        existing_cover_metadata=cover_metadata_by_item_id,
    )
    library_root = getattr(content_paths, "library", None)
    if library_root is None:
        return entries

    for folder in discover_user_library_folders(library_root):
        entries.extend(
            _local_book_entry(
                record,
                compute_checksum=compute_checksum,
                include_private_path=True,
                existing_cover_metadata=cover_metadata_by_item_id.get(record.id),
            )
            for record in scan_local_book_library(
                folder.path,
                library_root_kind=folder.root_kind,
                library_folder_prefix=folder.key,
            )
        )
    return entries


def collect_reading_source_items_for_refresh(
    existing_cover_metadata: dict[str, dict[str, Any]] | None = None,
) -> List[Dict[str, Any]]:
    return _local_book_entries_for_builtin_library(
        existing_cover_metadata,
        compute_checksum=True,
    )


def _audiobook_mode_capabilities() -> Dict[str, str]:
    return {
        LearningMode.READING.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.PODCAST_NORMAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.PODCAST_INTENSIVE.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_CASUAL.value: ModeCapabilityState.NATIVE.value,
        LearningMode.AUDIOBOOK_TIMELINE.value: ModeCapabilityState.DERIVABLE.value,
    }


def _normalize_mode_capabilities(raw: Any) -> Dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    result: Dict[str, str] = {}
    valid_values = {
        ModeCapabilityState.NATIVE.value,
        ModeCapabilityState.DERIVABLE.value,
        ModeCapabilityState.UNSUPPORTED.value,
    }
    for mode in LearningMode:
        value = raw.get(mode.value)
        if isinstance(value, str) and value in valid_values:
            result[mode.value] = value
    return result


def _build_podcast_item_resources(
    episode: PodcastEpisodeSummary,
) -> Dict[str, List[Dict[str, object]]]:
    return {
        "native": [
            {
                "resource_id": "res_audio_main",
                "kind": "audio",
                "mime": "audio/mpeg",
                "size_bytes": episode.file_size,
                "checksum": None,
                "download_url": f"/api/podcast/episode/{episode.id}/download",
            }
        ]
    }


def _update_source_item_if_changed(item: SourceItem, **values: Any) -> bool:
    changed = False
    for attr, next_value in values.items():
        if getattr(item, attr) != next_value:
            setattr(item, attr, next_value)
            changed = True
    return changed


async def refresh_podcast_source_items(
    db: AsyncSession,
    source: ContentSource,
    existing_items: Dict[str, SourceItem],
    rss_url: str,
) -> Tuple[int, Set[str]]:
    changed = 0
    active_item_ids: Set[str] = set()

    feed = await podcast_service.get_or_create_feed(db, rss_url)
    episode_stmt = select(*episode_summary_columns()).where(
        PodcastEpisode.feed_id == feed.id
    )
    episode_result = await db.execute(episode_stmt)

    for row in episode_result.mappings():
        episode = episode_summary_from_row(row)
        item_id = episode.guid
        active_item_ids.add(item_id)
        payload_capabilities = _podcast_mode_capabilities()
        payload_detail = {
            "feed_id": feed.id,
            "episode_id": episode.id,
            "audio_url": episode.audio_url,
            "duration_seconds": episode.duration_seconds,
            "transcript_status": episode.transcript_status,
        }
        payload_resources = _build_podcast_item_resources(episode)

        existing = existing_items.get(item_id)
        if existing is None:
            db.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id=item_id,
                    title=episode.title,
                    cover_url=episode.image_url,
                    summary=episode.description,
                    item_type="podcast_episode",
                    size_bytes=episode.file_size,
                    status="active",
                    capabilities_json=payload_capabilities,
                    detail_json=payload_detail,
                    resources_json=payload_resources,
                )
            )
            changed += 1
            continue

        if _update_source_item_if_changed(
            existing,
            title=episode.title,
            cover_url=episode.image_url,
            summary=episode.description,
            item_type="podcast_episode",
            size_bytes=episode.file_size,
            status="active",
            capabilities_json=payload_capabilities,
            detail_json=payload_detail,
            resources_json=payload_resources,
        ):
            changed += 1

    return changed, active_item_ids


async def refresh_reading_source_items(
    db: AsyncSession,
    source: ContentSource,
    existing_items: Dict[str, SourceItem],
    *,
    builtin_local_provider: str,
    prepared_items: List[Dict[str, Any]] | None = None,
) -> Tuple[int, Set[str]]:
    changed = 0
    active_item_ids: Set[str] = set()

    source_detail = source.detail_json if isinstance(source.detail_json, dict) else {}
    items: List[Dict[str, Any]] = []

    is_builtin_local_source = source_detail.get("provider") == builtin_local_provider
    if not is_builtin_local_source:
        raise ValueError("Only built-in local reading sources can be refreshed")

    existing_cover_metadata = {
        item_id: dict(cover)
        for item_id, item in existing_items.items()
        if isinstance(item.detail_json, dict)
        and isinstance((cover := item.detail_json.get("cover")), dict)
    }
    items = prepared_items
    if items is None:
        items = await run_in_threadpool(
            _local_book_entries_for_builtin_library,
            existing_cover_metadata,
        )
    logger.info(
        "Reading source refresh discovered local entries: source_id=%s items=%s",
        source.source_id,
        len(items),
    )

    total_items = len(items)
    summary = {
        "valid": 0,
        "created": 0,
        "updated": 0,
        "unchanged": 0,
        "skipped_invalid_item_id": 0,
    }
    for entry in items:
        item_id_raw = entry.get("item_id")
        if not isinstance(item_id_raw, str) or not item_id_raw.strip():
            summary["skipped_invalid_item_id"] += 1
            continue
        item_id: str = item_id_raw.strip()
        existing = existing_items.get(item_id)
        if (
            existing is not None
            and (existing.detail_json or {}).get("storage_mode") == "managed"
        ):
            # Explicit import/publication owns this item even if an old acquisition
            # copy still exists. Scans cannot replace its immutable index pointers.
            active_item_ids.add(item_id)
            continue
        summary["valid"] += 1
        title: str = item_id
        title_raw = entry.get("title")
        if isinstance(title_raw, str):
            trimmed_title = title_raw.strip()
            if trimmed_title:
                title = trimmed_title
        detail_raw = entry.get("detail_json")
        detail = detail_raw if isinstance(detail_raw, dict) else {}
        cover_url_value = (
            entry.get("cover_url") if isinstance(entry.get("cover_url"), str) else None
        )
        summary_value = (
            entry.get("summary") if isinstance(entry.get("summary"), str) else None
        )
        item_type_raw = entry.get("item_type")
        item_type = (
            item_type_raw
            if isinstance(item_type_raw, str) and item_type_raw.strip()
            else "book"
        )

        active_item_ids.add(item_id)
        resources_raw = entry.get("resources")
        resources = resources_raw if isinstance(resources_raw, dict) else {}
        native_resources = resources.get("native")
        size_bytes = None
        resource_checksum = None
        primary_download_url = None
        if isinstance(native_resources, list) and native_resources:
            first = native_resources[0]
            if isinstance(first, dict):
                if isinstance(first.get("size_bytes"), int):
                    size_bytes = first["size_bytes"]
                if isinstance(first.get("checksum"), str):
                    resource_checksum = first["checksum"]
                if isinstance(first.get("download_url"), str):
                    primary_download_url = first["download_url"]
        if size_bytes is None and isinstance(entry.get("size_bytes"), int):
            size_bytes = entry["size_bytes"]

        existing = existing_items.get(item_id)
        checksum = await run_in_threadpool(
            _resolve_local_entry_checksum,
            entry,
            existing,
            detail=detail,
            size_bytes=size_bytes,
            resource_checksum=resource_checksum,
        )

        capabilities = _normalize_mode_capabilities(entry.get("mode_capabilities"))
        if not capabilities:
            capabilities = {
                LearningMode.READING.value: ModeCapabilityState.NATIVE.value,
                LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.DERIVABLE.value,
            }

        payload_detail: Dict[str, Any] = {
            "published_at": entry.get("published_at"),
            "author": entry.get("author"),
            "lang": entry.get("lang"),
            "collection_id": entry.get("collection_id"),
            "is_latest": bool(entry.get("is_latest", False)),
            "book_id": entry.get("book_id"),
            "filename": entry.get("filename"),
        }
        payload_detail.update(detail)
        if is_builtin_local_source:
            payload_detail.pop("owner_user_id", None)
        if is_builtin_local_source and "index_status" not in payload_detail:
            payload_detail["index_status"] = "discovered"
        if primary_download_url:
            payload_detail["download_url"] = primary_download_url
        existing_detail = (
            existing.detail_json
            if existing is not None and isinstance(existing.detail_json, dict)
            else {}
        )
        if checksum and (existing is None or "source_checksum" in existing_detail):
            payload_detail["source_checksum"] = checksum

        is_managed_upload = _is_managed_upload_detail(payload_detail)
        if existing is None:
            item = SourceItem(
                source_db_id=source.id,
                item_id=item_id,
                title=title,
                cover_url=cover_url_value,
                summary=summary_value,
                item_type=item_type,
                size_bytes=size_bytes,
                checksum=checksum,
                status=("processing" if is_managed_upload else "active"),
                capabilities_json=capabilities,
                detail_json=payload_detail,
                resources_json=resources,
            )
            db.add(item)
            await db.flush()
            existing_items[item_id] = item
            changed += 1
            summary["created"] += 1
            continue

        # Heal legacy rows after the one required checksum pass. A known size is
        # checksum-reuse metadata, not a source-identity change by itself.
        stored_size_bytes = size_bytes
        source_identity_changed = (
            is_builtin_local_source
            and _local_source_identity_changed(
                existing,
                payload_detail=payload_detail,
                checksum=checksum,
                size_bytes=size_bytes,
            )
        )
        candidate_existing_format = str(
            existing_detail.get("source_format") or ""
        ).lower()
        candidate_next_format = str(payload_detail.get("source_format") or "").lower()
        if source_identity_changed and "pdf" in {
            candidate_existing_format,
            candidate_next_format,
        }:
            locked_item = await lock_pdf_source_item(
                db,
                source_item_id=existing.id,
            )
            if locked_item is None:
                continue
            # The publication fence refreshes metadata only. This writer now
            # needs authoritative content to preserve unrelated retained fields.
            locked_item = await get_source_item_content(db, locked_item.id)
            if locked_item is None:
                continue
            existing = locked_item
            existing_items[item_id] = locked_item
            existing_detail = (
                locked_item.detail_json
                if isinstance(locked_item.detail_json, dict)
                else {}
            )
            source_identity_changed = _local_source_identity_changed(
                locked_item,
                payload_detail=payload_detail,
                checksum=checksum,
                size_bytes=size_bytes,
            )

        if checksum and source_identity_changed:
            payload_detail["source_checksum"] = checksum
        next_detail = (
            _clear_stale_source_detail(payload_detail)
            if source_identity_changed
            else _preserve_content_index_detail(
                payload_detail,
                existing.detail_json,
            )
        )
        if (
            LearningMode.SENTENCE_STUDY.value in capabilities
            and not resolve_language_context(
                next_detail.get("content_language")
            ).learning_language
        ):
            capabilities[LearningMode.SENTENCE_STUDY.value] = (
                ModeCapabilityState.UNSUPPORTED.value
            )
        existing_source_format = str(existing_detail.get("source_format") or "").lower()
        next_source_format = str(next_detail.get("source_format") or "").lower()
        previous_revision = _normalized_sha256_revision(existing.checksum)
        current_revision = _normalized_sha256_revision(checksum)
        if (
            source_identity_changed
            and previous_revision is not None
            and current_revision is not None
            and previous_revision != current_revision
            and "pdf" in {existing_source_format, next_source_format}
        ):
            reset_count = await _reset_replaced_pdf_progress(
                db,
                item=existing,
                previous_revision=previous_revision,
            )
            next_detail["pdf_replacement_policy"] = {
                "policy": "reset_progress_v1",
                "previous_document_revision": previous_revision,
                "document_revision": current_revision,
                "progress_rows_reset": reset_count,
                "applied_at": utc_now().isoformat(),
            }
            logger.info(
                "Reset PDF progress after source replacement: item_id=%s "
                "previous_revision=%s revision=%s rows=%s",
                existing.item_id,
                previous_revision,
                current_revision,
                reset_count,
            )

        next_status = (
            _managed_upload_refresh_status(
                existing,
                existing_detail=existing_detail,
                source_identity_changed=source_identity_changed,
            )
            if is_managed_upload
            else "active"
        )
        if _update_source_item_if_changed(
            existing,
            title=title,
            cover_url=cover_url_value,
            summary=summary_value,
            item_type=item_type,
            size_bytes=stored_size_bytes,
            checksum=checksum,
            status=next_status,
            capabilities_json=capabilities,
            detail_json=next_detail,
            resources_json=resources,
        ):
            changed += 1
            summary["updated"] += 1
        else:
            summary["unchanged"] += 1

    logger.info(
        "Reading source refresh items summary: source_id=%s items=%s valid=%s created=%s updated=%s unchanged=%s skipped_invalid_item_id=%s",
        source.source_id,
        total_items,
        summary["valid"],
        summary["created"],
        summary["updated"],
        summary["unchanged"],
        summary["skipped_invalid_item_id"],
    )
    logger.info(
        "Reading source refresh complete: source_id=%s changed=%s active_items=%s",
        source.source_id,
        changed,
        len(active_item_ids),
    )
    return changed, active_item_ids


async def refresh_audiobook_source_items(
    db: AsyncSession,
    source: ContentSource,
    existing_items: Dict[str, SourceItem],
    *,
    builtin_local_provider: str,
) -> Tuple[int, Set[str]]:
    changed = 0
    active_item_ids: Set[str] = set()

    source_detail = source.detail_json if isinstance(source.detail_json, dict) else {}
    if source_detail.get("provider") != builtin_local_provider:
        raise ValueError("Unsupported audiobook source provider")

    provider = content_service.get_provider("audiobook")
    if not isinstance(provider, AudiobookProvider):
        raise ValueError("Audiobook provider not available")

    books = await run_in_threadpool(provider.list_audiobooks)
    for book in books:
        if not isinstance(book, dict):
            continue
        item_id_raw = book.get("id")
        if not isinstance(item_id_raw, str) or not item_id_raw.strip():
            continue
        item_id = item_id_raw.strip()
        existing = existing_items.get(item_id)
        if (
            existing is not None
            and (existing.detail_json or {}).get("storage_mode") == "managed"
        ):
            active_item_ids.add(item_id)
            continue
        title_raw = book.get("title")
        title: str = item_id
        if isinstance(title_raw, str):
            trimmed_title = title_raw.strip()
            if trimmed_title:
                title = trimmed_title
        cover_image_url = (
            book.get("cover_image_url")
            if isinstance(book.get("cover_image_url"), str)
            else None
        )
        description_value = (
            book.get("description")
            if isinstance(book.get("description"), str)
            else None
        )

        active_item_ids.add(item_id)

        payload_detail = {
            "book_id": item_id,
            "canonical_id": book.get("canonical_id"),
            "author": book.get("author"),
            "description": description_value,
            "track_count": book.get("track_count"),
            "transcript_status": book.get("transcript_status"),
        }
        payload_resources: Dict[str, List[Dict[str, object]]] = {"native": []}
        payload_capabilities = _audiobook_mode_capabilities()

        if existing is None:
            db.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id=item_id,
                    title=title,
                    cover_url=cover_image_url,
                    summary=(description_value or "Local audiobook resource"),
                    item_type="audiobook_book",
                    size_bytes=None,
                    status="active",
                    capabilities_json=payload_capabilities,
                    detail_json=payload_detail,
                    resources_json=payload_resources,
                )
            )
            changed += 1
            continue

        if _update_source_item_if_changed(
            existing,
            title=title,
            cover_url=cover_image_url,
            summary=description_value or "Local audiobook resource",
            item_type="audiobook_book",
            size_bytes=None,
            status="active",
            capabilities_json=payload_capabilities,
            detail_json=payload_detail,
            resources_json=payload_resources,
        ):
            changed += 1

    return changed, active_item_ids
