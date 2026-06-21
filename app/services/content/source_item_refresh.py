import logging
import hashlib
from pathlib import Path
from typing import Any, Dict, List, Set, Tuple
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.podcast_orm import PodcastEpisode
from app.models.content.source_subscription_schemas import (
    LearningMode,
    ModeCapabilityState,
)
from app.models.orm import ContentSource, SourceItem
from app.services.content.core.content_service import content_service
from app.services.content.reading.local_book_library import (
    CONVERTIBLE_FORMATS,
    LocalBookRecord,
    scan_local_book_library,
)
from app.services.content.reading.local_book_metadata_service import enrich_local_book_metadata
from app.services.content.reading.local_book_cover_service import generate_local_book_cover_metadata
from app.services.content.reading.remote_reading_cover_cache_service import (
    generate_remote_reading_cover_metadata,
    get_remote_reading_cover_asset,
    is_remote_reading_data_image_uri,
)
from app.services.content.podcast.podcast_service import podcast_service
from app.services.content.core.resource_paths import content_paths
from app.services.content.library_folders import discover_user_library_folders
from app.services.content.subscription.source_subscription_discover import invalidate_discover_json
from app.services.content_providers.audiobook_provider import AudiobookProvider


logger = logging.getLogger(__name__)

CONTENT_INDEX_DETAIL_KEYS = {
    "index_status",
    "indexed_at",
    "indexed_epub_book_id",
    "indexed_pdf_item_id",
    "index_fingerprint",
    "index_error",
    "indexed_units",
    "epub_filename",
    "epub_unit_model_version",
    "epub_parse_quality_status",
    "epub_parse_report",
    "pdf_unit_model_version",
    "page_count",
}

STALE_SOURCE_DETAIL_KEYS = {
    *CONTENT_INDEX_DETAIL_KEYS,
}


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
        return True
    existing_detail = existing.detail_json if isinstance(existing.detail_json, dict) else {}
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
        capabilities[LearningMode.SENTENCE_STUDY.value] = ModeCapabilityState.NATIVE.value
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
    digest = hashlib.sha256()
    with record.primary_path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return f"sha256:{digest.hexdigest()}"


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


def _local_book_entry(record: LocalBookRecord) -> Dict[str, Any]:
    metadata = enrich_local_book_metadata(
        record,
        local_epub_dir=content_paths.downloaded_reading,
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
    cover_metadata = (
        generate_local_book_cover_metadata(record) if metadata.cover_url else None
    )
    if cover_metadata:
        detail["cover"] = cover_metadata
    checksum = _local_book_checksum(record)
    if checksum:
        detail["source_checksum"] = checksum
    return {
        "item_id": record.id,
        "item_type": "book",
        "title": record.title,
        "cover_url": metadata.cover_url,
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


def _local_book_entries(root) -> List[Dict[str, Any]]:
    return [_local_book_entry(record) for record in scan_local_book_library(root)]


def _local_book_entries_for_builtin_library() -> List[Dict[str, Any]]:
    entries = _local_book_entries(content_paths.local_books)
    library_root = getattr(content_paths, "library", None)
    if library_root is None:
        return entries

    for folder in discover_user_library_folders(library_root):
        entries.extend(
            _local_book_entry(record)
            for record in scan_local_book_library(
                folder.path,
                library_root_kind=folder.root_kind,
                library_folder_prefix=folder.key,
            )
        )
    return entries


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
    episode: PodcastEpisode,
) -> Dict[str, List[Dict[str, object]]]:
    return {
        "native": [
            {
                "resource_id": "res_audio_main",
                "kind": "audio",
                "mime": "audio/mpeg",
                "size_bytes": episode.file_size,
                "checksum": None,
                "download_url": f"/api/shelf/items/{episode.id}/download",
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


def _convert_old_book_to_item(book: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "item_id": book.get("book_id"),
        "item_type": "book",
        "title": book.get("title"),
        "published_at": book.get("published_at"),
        "cover_url": book.get("cover_url")
        if isinstance(book.get("cover_url"), str)
        else None,
        "summary": (
            book.get("summary")
            if isinstance(book.get("summary"), str)
            else (
                book.get("description")
                if isinstance(book.get("description"), str)
                else None
            )
        ),
        "author": book.get("author"),
        "lang": book.get("lang"),
        "collection_id": book.get("collection_id"),
        "is_latest": bool(book.get("is_latest", False)),
        "tags": book.get("tags") or [],
        "resources": {
            "native": [
                {
                    "resource_id": "res_epub_main",
                    "kind": "document",
                    "mime": book.get("mime") or "application/epub+zip",
                    "download_url": book.get("url"),
                    "size_bytes": None,
                    "checksum": None,
                }
            ]
        },
        "mode_capabilities": _reading_mode_capabilities(),
    }


def _coerce_source_items_payload(payload: Dict[str, Any]) -> List[Dict[str, Any]]:
    raw_items = payload.get("items")
    if isinstance(raw_items, list):
        return [item for item in raw_items if isinstance(item, dict)]

    raw_books = payload.get("books")
    if isinstance(raw_books, list):
        return [
            _convert_old_book_to_item(book)
            for book in raw_books
            if isinstance(book, dict)
        ]

    return []


async def refresh_podcast_source_items(
    db: AsyncSession,
    source: ContentSource,
    existing_items: Dict[str, SourceItem],
    rss_url: str,
) -> Tuple[int, Set[str]]:
    changed = 0
    active_item_ids: Set[str] = set()

    feed = await podcast_service.get_or_create_feed(db, rss_url)
    episode_stmt = select(PodcastEpisode).where(PodcastEpisode.feed_id == feed.id)
    episode_result = await db.execute(episode_stmt)
    episodes = episode_result.scalars().all()

    for episode in episodes:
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
    fetch_json,
) -> Tuple[int, Set[str]]:
    changed = 0
    active_item_ids: Set[str] = set()

    source_detail = source.detail_json if isinstance(source.detail_json, dict) else {}
    items: List[Dict[str, Any]] = []

    is_builtin_local_source = source_detail.get("provider") == builtin_local_provider
    if is_builtin_local_source:
        items = await run_in_threadpool(_local_book_entries_for_builtin_library)
        logger.info(
            "Reading source refresh discovered local entries: source_id=%s items=%s",
            source.source_id,
            len(items),
        )
    else:
        items_url = source_detail.get("items_url")
        if not isinstance(items_url, str) or not items_url.strip():
            raise ValueError("Source items_url is missing")

        invalidate_discover_json(items_url)
        payload = await fetch_json(items_url)
        items = _coerce_source_items_payload(payload)
        logger.info(
            "Reading source refresh fetched remote entries: source_id=%s items=%s",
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
        checksum = entry.get("checksum") if isinstance(entry.get("checksum"), str) else None
        primary_download_url = None
        if isinstance(native_resources, list) and native_resources:
            first = native_resources[0]
            if isinstance(first, dict):
                if isinstance(first.get("size_bytes"), int):
                    size_bytes = first["size_bytes"]
                if isinstance(first.get("checksum"), str):
                    checksum = first["checksum"]
                if isinstance(first.get("download_url"), str):
                    primary_download_url = first["download_url"]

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
        if is_builtin_local_source and "index_status" not in payload_detail:
            payload_detail["index_status"] = "discovered"
        if primary_download_url:
            payload_detail["download_url"] = primary_download_url

        existing = existing_items.get(item_id)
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
                status="active",
                capabilities_json=capabilities,
                detail_json=payload_detail,
                resources_json=resources,
            )
            db.add(item)
            await db.flush()
            existing_items[item_id] = item
            if (
                not is_builtin_local_source
                and cover_url_value
                and is_remote_reading_data_image_uri(cover_url_value)
            ):
                cover_metadata = await run_in_threadpool(
                    generate_remote_reading_cover_metadata,
                    item_db_id=item.id,
                    cover_url=cover_url_value,
                    existing_metadata=None,
                )
                if cover_metadata:
                    payload_detail = dict(payload_detail)
                    payload_detail["original_cover_url"] = cover_url_value
                    payload_detail["cover"] = cover_metadata
                    item.detail_json = payload_detail
                    item.cover_url = None
            changed += 1
            summary["created"] += 1
            continue

        if (
            not is_builtin_local_source
            and cover_url_value
            and is_remote_reading_data_image_uri(cover_url_value)
        ):
            existing_detail = existing.detail_json if isinstance(existing.detail_json, dict) else {}
            existing_cover = (
                existing_detail.get("cover")
                if isinstance(existing_detail.get("cover"), dict)
                else None
            )
            cover_metadata = await run_in_threadpool(
                generate_remote_reading_cover_metadata,
                item_db_id=existing.id,
                cover_url=cover_url_value,
                existing_metadata=existing_cover,
            )
            if cover_metadata:
                payload_detail["original_cover_url"] = cover_url_value
                payload_detail["cover"] = cover_metadata
                cover_url_value = None
            elif existing_cover and get_remote_reading_cover_asset(existing_cover):
                payload_detail["cover"] = existing_cover
                cover_url_value = None

        source_identity_changed = is_builtin_local_source and _local_source_identity_changed(
            existing,
            payload_detail=payload_detail,
            checksum=checksum,
            size_bytes=size_bytes,
        )
        next_detail = (
            _clear_stale_source_detail(payload_detail)
            if source_identity_changed
            else _preserve_content_index_detail(
                payload_detail,
                existing.detail_json,
            )
        )

        if _update_source_item_if_changed(
            existing,
            title=title,
            cover_url=cover_url_value,
            summary=summary_value,
            item_type=item_type,
            size_bytes=size_bytes,
            checksum=checksum,
            status="active",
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
            "author": book.get("author"),
            "description": description_value,
            "track_count": book.get("track_count"),
            "transcript_status": book.get("transcript_status"),
        }
        payload_resources: Dict[str, List[Dict[str, object]]] = {"native": []}
        payload_capabilities = _audiobook_mode_capabilities()

        existing = existing_items.get(item_id)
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
