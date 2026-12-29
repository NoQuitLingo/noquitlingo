import asyncio
import hashlib
from collections.abc import Iterator
from contextlib import AsyncExitStack
from dataclasses import replace
import inspect
import logging
import os
from email.utils import formatdate
from pathlib import Path
from threading import Lock
from typing import Annotated, BinaryIO, Callable, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.api.deps.content_runtime import (
    get_content_delivery,
    get_content_read_stack,
    get_managed_files,
)
from app.api.security.auth_deps import AuthenticatedPrincipal, get_current_user
from app.services.content.core.content_delivery import (
    ContentDelivery,
    DeliveryActor,
    delivery_error,
)
from app.services.core.managed_files import ManagedFiles
from app.services.content.core.managed_byte_response import managed_byte_response
from app.services.content.core.local_retention import (
    page_image_content_key,
    retained_image_response,
)
from app.services.content.core.bundle_projection import (
    build_core_bundle_payload as _build_core_bundle_payload,
)
from app.services.content.reading import (
    epub_bundle_response,
    epub_core_response,
    epub_read_ahead,
    epub_state_response,
    managed_cover_read,
    managed_epub_read,
    managed_pdf_read,
)
from app.services.content_providers.epub.delivery_manifest import image_resource_key
from app.api.security.auth_deps import get_current_user_id_with_access_or_refresh
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.content.content_schemas import ContentBundleResponse, SourceType
from app.models.content.reading_cache_schemas import (
    ReadingCoreResponse,
    ReadingStateResponse,
)
from app.services.content.core.reading_cache_projection import (
    project_reading_core,
    project_reading_state,
    reading_core_revision,
)
from app.services.content.subscription import source_subscription_service
from app.services.content.reading.instance_library_access import source_item_detail
from app.services.content.core import (
    content_bundle_overlay_service,
    content_progress_service,
    reading_bootstrap_service,
)
from app.services.content.core.content_service import content_service
from app.services.content.core.source_snapshot import SourceSnapshotSizeLimitError
from app.services.content.index import content_index_query_service
from app.services.content.reading.local_book_cover_service import (
    LOCAL_BOOK_SOURCE_TYPE,
    get_local_book_cover_asset,
)
from app.services.content.comic.comic_asset_service import (
    get_indexed_comic_cover_thumbnail_metadata,
    resolve_indexed_comic_filename,
    resolve_managed_comic_item_id,
)
from app.services.content.comic import managed_comic_read
from app.services.content.comic.comic_cover_service import (
    get_comic_cover_thumbnail_asset,
)
from app.services.content.plain_text_local_service import get_plain_text_bundle
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.comic.revision import ComicDocumentRevisionChanged
from app.services.content_providers.epub.asset_service import resolve_document_href
from app.services.content_providers.epub_provider import (
    EpubArtifactConsistencyError,
)
from app.services.content_providers.pdf.provider import (
    PdfDocumentRevisionMismatchError,
    PdfProvider,
)
from app.services.content_providers.pdf.runtime import PdfRuntimeBusyError
from app.services.content_providers.pdf.source_identity import (
    PdfSnapshotSizeLimitError,
    VerifiedPdfSnapshot,
    acquire_verified_pdf_snapshot,
)
from app.services.core.cache_service import cache_service
from app.services.core.observability import (
    ApplicationError,
    log_event,
    report_exception,
)
from app.services.core.source_id import (
    EPUB_UNIT_MODEL_VERSION,
    parse_epub_source_id,
    parse_source_id,
)
from app.services.learning.collocation_bootstrap_service import (
    collocation_bootstrap_service,
)

router = APIRouter()
logger = logging.getLogger(__name__)

_BUNDLE_CORE_SCHEMA_VERSION = 3
_PDF_STREAM_CHUNK_SIZE = 64 * 1024
_MAX_PDF_DOCUMENT_BYTES = 2 * 1024 * 1024 * 1024
_bundle_core_singleflight_lock = asyncio.Lock()
_bundle_core_singleflight_tasks: dict[str, asyncio.Task[dict]] = {}


def _local_book_cover_cache_control(
    asset_path: str,
    cover_metadata: dict | None,
) -> str:
    if (
        asset_path in {"cover-thumb", "cover-large"}
        and isinstance(cover_metadata, dict)
        and isinstance(cover_metadata.get("version"), str)
        and cover_metadata["version"].strip()
    ):
        return "private, max-age=31536000, immutable"
    return "private, max-age=86400"


def _comic_asset_cache_control(asset_path: str) -> str:
    # Internal immutable caches are below admission, not a public byte grant.
    return "private, no-store"


def _pdf_document_etag(document_revision: str) -> str:
    return f'"{document_revision.removeprefix("sha256:")}"'


def _pdf_document_headers(
    *,
    content_length: int,
    document_revision: str,
    modified_at: float,
) -> dict[str, str]:
    return {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-cache",
        "Content-Encoding": "identity",
        "Content-Length": str(content_length),
        "ETag": _pdf_document_etag(document_revision),
        "Last-Modified": formatdate(modified_at, usegmt=True),
        "X-Content-Type-Options": "nosniff",
    }


def _parse_pdf_range(range_header: str, *, size: int) -> tuple[int, int]:
    value = (range_header or "").strip()
    if not value.startswith("bytes=") or "," in value:
        raise ValueError("Invalid PDF byte range")
    start_text, separator, end_text = value[6:].partition("-")
    if separator != "-":
        raise ValueError("Invalid PDF byte range")
    if not start_text and not end_text:
        raise ValueError("Invalid PDF byte range")
    if start_text:
        start = int(start_text)
        end = int(end_text) if end_text else size - 1
    else:
        suffix_length = int(end_text)
        if suffix_length <= 0:
            raise ValueError("Invalid PDF byte range")
        start = max(size - suffix_length, 0)
        end = size - 1
    if start < 0 or end < start or start >= size:
        raise ValueError("Invalid PDF byte range")
    return start, min(end, size - 1)


def _pdf_range_not_satisfiable(size: int) -> ApplicationError:
    return ApplicationError(
        code="pdf.range_not_satisfiable",
        status_code=416,
        safe_message="The requested PDF byte range is not available.",
        safe_params={"size_bytes": size},
        headers={"Accept-Ranges": "bytes", "Content-Range": f"bytes */{size}"},
    )


def _open_pdf_file_identity(file: BinaryIO) -> tuple[int, int, int, int, int]:
    stat = os.fstat(file.fileno())
    return (
        stat.st_dev,
        stat.st_ino,
        stat.st_size,
        stat.st_mtime_ns,
        stat.st_ctime_ns,
    )


class _PdfResponseCleanup:
    def __init__(self, file: BinaryIO, snapshot: VerifiedPdfSnapshot) -> None:
        self._file = file
        self._snapshot = snapshot
        self._lock = Lock()
        self._closed = False

    def __call__(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
        self._file.close()
        self._snapshot.release()


class _PdfStreamingResponse(StreamingResponse):
    def __init__(self, *args, cleanup: Callable[[], None], **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self._cleanup = cleanup

    async def __call__(self, scope, receive, send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            self._cleanup()


def _iter_pdf_file_range(
    file: BinaryIO,
    *,
    start: int,
    length: int,
    expected_file_identity: tuple[int, int, int, int, int],
    cleanup: Callable[[], None],
) -> Iterator[bytes]:
    remaining = length
    try:
        file.seek(start)
        while remaining > 0:
            if _open_pdf_file_identity(file) != expected_file_identity:
                raise PdfDocumentRevisionMismatchError(
                    "PDF document changed while it was streamed"
                )
            chunk = file.read(min(_PDF_STREAM_CHUNK_SIZE, remaining))
            if _open_pdf_file_identity(file) != expected_file_identity:
                raise PdfDocumentRevisionMismatchError(
                    "PDF document changed while it was streamed"
                )
            if not chunk:
                raise OSError("PDF document ended before the response range completed")
            remaining -= len(chunk)
            yield chunk
    finally:
        cleanup()


def _pdf_runtime_busy(exc: PdfRuntimeBusyError) -> ApplicationError:
    return ApplicationError(
        code="pdf.runtime_busy",
        status_code=503,
        safe_message="PDF rendering is busy. Try again shortly.",
        retryable=True,
        headers={"Retry-After": str(exc.retry_after_seconds)},
    )


def _pdf_document_too_large() -> ApplicationError:
    return ApplicationError(
        code="pdf.document_too_large",
        status_code=413,
        safe_message="The PDF exceeds the serving size limit.",
        safe_params={"max_bytes": _MAX_PDF_DOCUMENT_BYTES},
    )


def _serve_pdf_document_asset(
    pdf_path: Path,
    *,
    range_header: str | None,
    is_head: bool,
    document_revision: str,
    expected_source_size_bytes: int | None = None,
    expected_source_mtime_ns: int | None = None,
) -> Response:
    try:
        snapshot = acquire_verified_pdf_snapshot(
            pdf_path,
            expected_document_revision=document_revision,
            expected_size_bytes=expected_source_size_bytes,
            expected_mtime_ns=expected_source_mtime_ns,
            max_bytes=_MAX_PDF_DOCUMENT_BYTES,
        )
    except PdfSnapshotSizeLimitError as exc:
        raise _pdf_document_too_large() from exc
    except OSError as exc:
        raise HTTPException(
            status_code=404, detail="PDF document is unavailable"
        ) from exc

    try:
        file = snapshot.open()
    except Exception:
        snapshot.release()
        raise
    cleanup = _PdfResponseCleanup(file, snapshot)
    try:
        stat = os.fstat(file.fileno())
        file_identity = _open_pdf_file_identity(file)
        size = stat.st_size
        if size <= 0:
            raise HTTPException(status_code=404, detail="PDF document is empty")

        status_code = 200
        start = 0
        end = size - 1
        if range_header:
            try:
                start, end = _parse_pdf_range(range_header, size=size)
            except (TypeError, ValueError):
                raise _pdf_range_not_satisfiable(size)
            status_code = 206

        length = end - start + 1
        headers = _pdf_document_headers(
            content_length=length,
            document_revision=document_revision,
            modified_at=snapshot.source_mtime_ns / 1_000_000_000,
        )
        if status_code == 206:
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"

        if is_head:
            cleanup()
            return Response(
                content=b"",
                status_code=status_code,
                media_type="application/pdf",
                headers=headers,
            )

        return _PdfStreamingResponse(
            _iter_pdf_file_range(
                file,
                start=start,
                length=length,
                expected_file_identity=file_identity,
                cleanup=cleanup,
            ),
            status_code=status_code,
            media_type="application/pdf",
            headers=headers,
            cleanup=cleanup,
        )
    except Exception:
        cleanup()
        raise


async def _close_content_db_session_before_file_work(db: object) -> None:
    close = getattr(db, "close", None)
    if not callable(close):
        return
    result = close()
    if inspect.isawaitable(result):
        await result


def _get_progress_total_from_bundle_payload(payload: dict) -> int:
    metadata = (
        payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {}
    )
    progress_unit = metadata.get("progress_unit")
    if progress_unit == "page":
        blocks = [
            block
            for block in payload.get("blocks", []) or []
            if isinstance(block, dict)
        ]
        page_indexes = [
            int(block["page_index"])
            for block in blocks
            if block.get("page_index") is not None
            and str(block.get("page_index")).lstrip("-").isdigit()
        ]
        page_count = max(page_indexes) + 1 if page_indexes else 0
        if page_count <= 0:
            page_count = sum(1 for block in blocks if block.get("type") == "image")
        if page_count <= 0 and metadata.get("content_profile") == "fixed_layout":
            page_count = 1
        return max(page_count, 0)
    sentence_count = payload.get("sentence_count")
    if sentence_count is None:
        sentence_count = len(payload.get("sentences", []) or [])
    return max(int(sentence_count or 0), 0)


def _get_sentence_texts_from_bundle_payload(payload: dict) -> list[str]:
    flattened = payload.get("sentences")
    if isinstance(flattened, list):
        texts = [
            str(sentence.get("text") or "").strip()
            for sentence in flattened
            if isinstance(sentence, dict) and str(sentence.get("text") or "").strip()
        ]
        if texts:
            return texts

    texts: list[str] = []
    for block in payload.get("blocks", []) or []:
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        block_sentences = block.get("sentences")
        if not isinstance(block_sentences, list):
            continue
        texts.extend(
            normalized
            for sentence in block_sentences
            if (normalized := str(sentence or "").strip())
        )
    return texts


def _supports_collocation_bootstrap(payload: dict) -> bool:
    """Keep sentence decoration snapshots out of page/region reader bundles."""
    metadata = payload.get("metadata")
    if not isinstance(metadata, dict):
        return True

    progress_unit = str(metadata.get("progress_unit") or "").strip().lower()
    content_profile = str(metadata.get("content_profile") or "").strip().lower()
    return progress_unit not in {"page", "region"} and content_profile not in {
        "image_pages",
        "fixed_layout",
    }


async def _build_epub_core_bundle_payload(
    *,
    core_cache_key: str,
    resolved_filename: str,
    chapter_index: int,
    include_sentences: bool,
    can_use_cache: bool,
    expected_artifact_key: str,
) -> dict:
    def require_expected_artifact(payload: dict) -> dict:
        metadata = payload.get("metadata")
        actual_artifact_key = (
            metadata.get("artifact_key") if isinstance(metadata, dict) else None
        )
        if actual_artifact_key != expected_artifact_key:
            raise EpubArtifactConsistencyError(
                "EPUB bundle artifact key does not match active index"
            )
        return payload

    async def _build_and_cache() -> dict:
        if can_use_cache:
            cached = await cache_service.get(core_cache_key)
            if cached is not None:
                return require_expected_artifact(cached)

        bundle = await content_service.get_content(
            SourceType.EPUB,
            filename=resolved_filename,
            chapter_index=chapter_index,
            expected_artifact_key=expected_artifact_key,
        )
        payload = _build_core_bundle_payload(
            bundle,
            include_sentences=include_sentences,
        )
        require_expected_artifact(payload)
        if can_use_cache:
            await cache_service.set(core_cache_key, payload, ttl_seconds=1200)
        return payload

    if not can_use_cache:
        return await _build_and_cache()

    cached = await cache_service.get(core_cache_key)
    if cached is not None:
        return require_expected_artifact(cached)

    async with _bundle_core_singleflight_lock:
        task = _bundle_core_singleflight_tasks.get(core_cache_key)
        if task is None:
            task = asyncio.create_task(_build_and_cache())
            _bundle_core_singleflight_tasks[core_cache_key] = task

    try:
        return await asyncio.shield(task)
    finally:
        if task.done():
            async with _bundle_core_singleflight_lock:
                if _bundle_core_singleflight_tasks.get(core_cache_key) is task:
                    del _bundle_core_singleflight_tasks[core_cache_key]


def _comic_provider_item_id(item_id: str, filename: str) -> str | None:
    return item_id if item_id != filename else None


def _pdf_provider_item_id(item_id: str, filename: str) -> str | None:
    return item_id if item_id != filename else None


async def _trigger_epub_reindex(reason: str) -> None:
    """Record a controlled repair condition; a read cannot import or rebuild.

    Scheduled managed maintenance considers recorded version policies only.
    Missing/corrupt maps require explicit repair, not a cache-miss parser job.
    """
    log_event(
        logger,
        "content.epub.repair_required",
        level=logging.WARNING,
        fields={"reason": reason},
    )


@router.get("/api/content/local-manifest")
async def get_local_manifest(
    source_id: str,
    request: Request,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    managed_files: Annotated[ManagedFiles | None, Depends(get_managed_files)] = None,
    read_stack: Annotated[AsyncExitStack, Depends(get_content_read_stack)] = None,
):
    from app.services.content.core.retained_json import (
        retained_json_key,
        retained_json_response,
        visual_manifest,
    )

    parsed = parse_source_id(source_id)
    if parsed is None or parsed.source_type not in {"pdf", "comic"}:
        raise HTTPException(status_code=400, detail="visual_manifest_source_invalid")
    payload = await get_content_bundle(
        source_id=source_id,
        include_sentences=False,
        user_id=user_id,
        db=db,
        session_factory=session_factory,
        managed_files=managed_files,
        read_stack=read_stack,
    )
    projected = await run_in_threadpool(visual_manifest, payload)
    return await retained_json_response(
        projected,
        key=retained_json_key("visual-manifest", source_id),
        revision=projected["metadata"]["document_revision"],
        if_none_match=request.headers.get("if-none-match"),
    )


@router.get(
    "/api/content/bundle",
    response_model=ContentBundleResponse,
    response_model_exclude_unset=True,
)
async def get_content_bundle(
    source_id: str,
    include_sentences: bool = True,
    include_collocation_bootstrap: bool = False,
    collocation_anchor_index: Optional[int] = None,
    include_text_layer: bool = False,
    text_layer_min_page: Optional[int] = None,
    text_layer_max_page: Optional[int] = None,
    document_revision: Optional[str] = None,
    book_code: Optional[str] = None,
    min_sequence: Optional[int] = None,
    max_sequence: Optional[int] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    managed_files: Annotated[ManagedFiles | None, Depends(get_managed_files)] = None,
    response: Response = None,
    read_stack: Annotated[AsyncExitStack, Depends(get_content_read_stack)] = None,
):
    """Return normalized content bundle with learning overlays."""
    parsed = parse_source_id(source_id)
    if not parsed:
        raise HTTPException(status_code=400, detail="Invalid source_id format")

    if parsed.source_type == SourceType.COMIC.value:
        managed_id = (
            await resolve_managed_comic_item_id(
                db, item_id=parsed.item_id, user_id=user_id
            )
            if managed_files is not None
            else None
        )
        if managed_id is not None:
            read = await managed_comic_read.resolve_comic_read(
                db,
                user_id=user_id,
                item_id=managed_id,
                source_id=source_id,
                revision=document_revision,
            )
            await _close_content_db_session_before_file_work(db)
            async with AsyncExitStack() as temporary:
                bundle = await managed_comic_read.comic_bundle(
                    managed_files,
                    read,
                    read_stack if read_stack is not None else temporary,
                )
                payload = await managed_files.work.run(
                    _build_core_bundle_payload, bundle, include_sentences=False
                )
            if response is not None:
                response.headers["Cache-Control"] = "private, no-store"
            return payload
        resolved = await resolve_indexed_comic_filename(
            db,
            item_id=parsed.item_id,
            user_id=user_id,
        )
        if not resolved:
            raise HTTPException(
                status_code=404, detail="Comic not found or not accessible"
            )
        provider_item_id = _comic_provider_item_id(parsed.item_id, resolved)
        await _close_content_db_session_before_file_work(db)
        content_params = {
            "filename": resolved,
            "unit_index": parsed.unit_index,
        }
        if provider_item_id is not None:
            content_params["item_id"] = provider_item_id
        try:
            bundle = await content_service.get_content(
                SourceType.COMIC, **content_params
            )
        except ComicDocumentRevisionChanged as exc:
            raise HTTPException(status_code=409, detail=exc.detail) from exc
        except ComicArchiveError as exc:
            raise HTTPException(
                status_code=400, detail="Comic document is unavailable"
            ) from exc
        return _build_core_bundle_payload(bundle, include_sentences=False)

    if parsed.source_type == SourceType.PDF.value:
        resource = await content_index_query_service.resolve_indexed_pdf_resource(
            db,
            user_id=user_id,
            item_reference=parsed.item_id,
        )
        if not resource:
            raise HTTPException(
                status_code=404, detail="PDF not found or not accessible"
            )
        content_index_query_service.require_pdf_document_revision(
            resource,
            document_revision,
        )
        if resource.managed_item_id is not None:
            document = await managed_pdf_read.resolve_pdf_resource(
                db,
                user_id=user_id,
                item_id=resource.managed_item_id,
                revision=resource.document_revision,
            )
            directory = await managed_pdf_read.resolve_pdf_resource(
                db,
                user_id=user_id,
                item_id=resource.managed_item_id,
                revision=resource.document_revision,
                key="resources",
            )
            await _close_content_db_session_before_file_work(db)
            try:
                bundle = await managed_pdf_read.pdf_bundle(
                    managed_files,
                    document,
                    directory,
                    include_text_layer=include_text_layer,
                    min_page=text_layer_min_page,
                    max_page=text_layer_max_page,
                )
            except PdfRuntimeBusyError as exc:
                raise _pdf_runtime_busy(exc) from exc
            if response is not None:
                response.headers["Cache-Control"] = "private, no-store"
            return _build_core_bundle_payload(bundle, include_sentences=False)
        provider_item_id = _pdf_provider_item_id(parsed.item_id, resource.filename)
        content_params = {
            "filename": resource.filename,
            "unit_index": parsed.unit_index,
            "include_text_layer": include_text_layer,
            "text_layer_min_page": text_layer_min_page,
            "text_layer_max_page": text_layer_max_page,
            "document_revision": resource.document_revision,
            "expected_source_size_bytes": resource.source_size_bytes,
            "expected_source_mtime_ns": resource.source_mtime_ns,
        }
        if provider_item_id is not None:
            content_params["item_id"] = provider_item_id
        await _close_content_db_session_before_file_work(db)
        try:
            bundle = await content_service.get_content(
                SourceType.PDF,
                **content_params,
            )
        except PdfDocumentRevisionMismatchError as exc:
            raise content_index_query_service.pdf_revision_changed_error(
                resource
            ) from exc
        except PdfRuntimeBusyError as exc:
            raise _pdf_runtime_busy(exc) from exc
        except (IndexError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        payload = _build_core_bundle_payload(bundle, include_sentences=False)
        metadata = payload.get("metadata")
        if not isinstance(metadata, dict):
            metadata = {}
            payload["metadata"] = metadata
        metadata["document_revision"] = resource.document_revision
        if resource.pdf_load_policy is not None:
            metadata["pdf_load_policy"] = resource.pdf_load_policy
        else:
            metadata.pop("pdf_load_policy", None)
        return payload

    if parsed.source_type == SourceType.PLAIN_TEXT.value:
        return await get_plain_text_bundle(
            db,
            user_id=user_id,
            source_id=source_id,
            include_sentences=include_sentences,
        )

    if parsed.source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported source_type for bundle endpoint: {parsed.source_type}",
        )

    if response is not None:
        response.headers["Cache-Control"] = "private, no-store"
    admitted_epub_read = (
        await managed_epub_read.resolve_managed_epub_read(
            db, user_id=user_id, source_id=source_id
        )
        if managed_files is not None
        else None
    )
    # Personal state can be large independently of the immutable chapter.
    if admitted_epub_read is not None:
        await _close_content_db_session_before_file_work(db)
        return epub_bundle_response.epub_bundle_response(
            managed_files,
            admitted_epub_read,
            include_sentences=include_sentences,
            include_collocation_bootstrap=include_collocation_bootstrap,
            collocation_anchor_index=collocation_anchor_index,
            book_code=book_code,
            min_sequence=min_sequence,
            max_sequence=max_sequence,
            session_factory=session_factory,
            user_id=user_id,
        )
    return await get_article_content(
        source_id=source_id,
        include_sentences=include_sentences,
        include_collocation_bootstrap=include_collocation_bootstrap,
        collocation_anchor_index=collocation_anchor_index,
        book_code=book_code,
        min_sequence=min_sequence,
        max_sequence=max_sequence,
        user_id=user_id,
        db=db,
        session_factory=session_factory,
        release_read_session=True,
        managed_files=managed_files,
        read_stack=read_stack,
        **(
            {"admitted_epub_read": admitted_epub_read}
            if admitted_epub_read is not None
            else {}
        ),
    )


async def _read_reading_projection_source(
    *,
    source_id: str,
    user_id: str,
    db: AsyncSession,
    state: bool,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    include_sentences: bool = True,
    include_collocation_bootstrap: bool = False,
    collocation_anchor_index: int | None = None,
    managed_files: ManagedFiles | None = None,
    read_stack: AsyncExitStack | None = None,
    admitted_epub_read: managed_epub_read.EpubRead | None = None,
) -> dict:
    parsed = parse_source_id(source_id)
    if parsed is None or parsed.source_type not in {"epub", "plain_text"}:
        raise HTTPException(status_code=400, detail="Unsupported Reading source")
    if parsed.source_type == "epub":
        return await get_article_content(
            source_id=source_id,
            include_sentences=include_sentences,
            include_collocation_bootstrap=state and include_collocation_bootstrap,
            collocation_anchor_index=collocation_anchor_index,
            user_id=user_id,
            db=db,
            include_learning_state=state,
            strict_state=state,
            include_lookup_highlight_indices=state,
            release_read_session=True,
            session_factory=session_factory,
            managed_files=managed_files,
            read_stack=read_stack,
            **(
                {"admitted_epub_read": admitted_epub_read}
                if admitted_epub_read is not None
                else {}
            ),
        )
    payload = await get_plain_text_bundle(
        db, user_id=user_id, source_id=source_id, include_sentences=include_sentences
    )
    await _close_content_db_session_before_file_work(db)
    if not state:
        return payload
    core_revision = await run_in_threadpool(reading_core_revision, payload)
    # Plain text is user-private. The authorized bundle lookup above must precede
    # every state read, including requests for a previously cached source.
    overlay_language = await content_bundle_overlay_service.overlay_language(
        db, user_id, payload["metadata"].get("content_language")
    )
    overlay = await content_bundle_overlay_service.build_study_overlay_for_source(
        db=db,
        user_id=user_id,
        source_id=payload["id"],
        learning_language=overlay_language,
    )
    payload["study_highlights"] = overlay["study_highlights"]
    payload["lookup_highlight_indices"] = overlay["lookup_highlight_indices"]
    payload["unclear_sentences"] = overlay["unclear_sentences"]
    payload["metadata"] = {
        **payload["metadata"],
        **await content_bundle_overlay_service.fetch_resume_overlay_metadata(
            db=db,
            user_id=user_id,
            source_id=payload["id"],
            source_type="plain_text",
            progress_total=payload["sentence_count"],
        ),
    }
    content_version = await cache_service.get_version("content", user_id)
    payload["reader_bootstrap"] = reading_bootstrap_service.build_reader_bootstrap(
        payload=payload,
        source_id=payload["id"],
        core_revision=core_revision,
        study_revision=f"content:{content_version}",
        lookup_count=overlay["lookup_count"],
        lookup_count_capped=overlay["lookup_count_capped"],
    )
    if include_collocation_bootstrap and _supports_collocation_bootstrap(payload):
        snapshot = await collocation_bootstrap_service.build_cached_snapshot(
            db=db,
            sentences=_get_sentence_texts_from_bundle_payload(payload),
            learning_language=overlay_language,
            anchor_hint=collocation_anchor_index,
            resume_anchor=payload["metadata"].get("resume_anchor"),
        )
        if snapshot is not None:
            payload["collocation_bootstrap"] = snapshot.model_dump(
                mode="json", exclude_none=True
            )
    return payload


@router.get("/api/content/reading/core", response_model=ReadingCoreResponse)
async def get_reading_core(
    source_id: str,
    include_sentences: bool = True,
    if_none_match: Annotated[str | None, Header(max_length=8192)] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    managed_files: Annotated[ManagedFiles | None, Depends(get_managed_files)] = None,
    read_stack: Annotated[AsyncExitStack, Depends(get_content_read_stack)] = None,
    navigation_from_source_id: Annotated[str | None, Query(max_length=2048)] = None,
    navigation_from_revision: Annotated[str | None, Query(max_length=128)] = None,
    accept_delivery: Annotated[
        Literal["v3"] | None, Header(alias="X-NoQuitLingo-Accept-Delivery")
    ] = None,
    delivery: Annotated[ContentDelivery | None, Depends(get_content_delivery)] = None,
    principal: AuthenticatedPrincipal | None = Depends(get_current_user),
    request: Request = None,
):
    if (
        request is not None
        and len(request.headers.getlist("X-NoQuitLingo-Accept-Delivery")) > 1
    ):
        raise delivery_error("content.delivery.invalid_request", 422)
    admitted_epub_read = None
    parsed = parse_source_id(source_id)
    if (
        managed_files is not None
        and parsed is not None
        and parsed.source_type == "epub"
    ):
        admitted_epub_read = await managed_epub_read.resolve_managed_epub_read(
            db, user_id=user_id, source_id=source_id
        )
        if admitted_epub_read is not None and epub_core_response.needs_prepared_core(
            admitted_epub_read
        ):
            await _close_content_db_session_before_file_work(db)
            response = epub_core_response.epub_core_response(
                managed_files,
                admitted_epub_read,
                requested_source_id=source_id,
                include_sentences=include_sentences,
                if_none_match=if_none_match,
                session_factory=session_factory,
                user_id=user_id,
            )
            response.headers.add_vary_header("X-NoQuitLingo-Accept-Delivery")
            return response
        if (
            admitted_epub_read is not None
            and navigation_from_source_id is not None
            and navigation_from_revision is not None
            and if_none_match is None
        ):
            # Optional SQL-only planning belongs to this freshly admitted small
            # demand. Projection closes SQL before byte work; rechecks still
            # compare the actual resources, never this advisory expansion.
            admitted_epub_read = replace(
                admitted_epub_read,
                chapter_batch_end=await epub_read_ahead.resolve_forward_batch_end(
                    db,
                    user_id=user_id,
                    read=admitted_epub_read,
                    previous_source_id=navigation_from_source_id,
                    previous_revision=navigation_from_revision,
                ),
            )
    if (
        admitted_epub_read is not None
        and accept_delivery == "v3"
        and if_none_match is None
        and delivery is not None
    ):
        await _close_content_db_session_before_file_work(db)
        response = await delivery.negotiate_chapter(
            DeliveryActor(
                user_id,
                principal.token_version if principal is not None else None,
                principal.token_expires_at if principal is not None else None,
            ),
            admitted_epub_read,
            requested_source_id=source_id,
            include_sentences=include_sentences,
        )
        if response is not None:
            return response
    payload = await _read_reading_projection_source(
        source_id=source_id,
        user_id=user_id,
        db=db,
        state=False,
        include_sentences=include_sentences,
        session_factory=session_factory,
        managed_files=managed_files,
        read_stack=read_stack,
        admitted_epub_read=admitted_epub_read,
    )
    await _close_content_db_session_before_file_work(db)

    def serialize_core() -> tuple[bytes, str, str]:
        core = project_reading_core(payload, source_id)
        body = core.model_dump_json(exclude_none=True).encode()
        # GZipMiddleware may encode these bytes after this endpoint returns.
        # The validator names the decoded representation, not encoded bytes.
        return (
            body,
            f'W/"reading-core-v1-{hashlib.sha256(body).hexdigest()}"',
            core.core_revision,
        )

    body, etag, core_revision = await run_in_threadpool(serialize_core)
    from app.services.content.core.local_retention import (
        chapter_content_key,
        local_retention_headers,
    )

    headers = {
        "ETag": etag,
        **local_retention_headers(
            key=chapter_content_key(source_id, include_sentences),
            revision=core_revision,
        ),
    }
    candidates = [
        part.strip().removeprefix("W/") for part in (if_none_match or "").split(",")
    ]
    # Authorization and exact active artifact lookup always precede validation.
    if etag.removeprefix("W/") in candidates or "*" in candidates:
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json", headers=headers)


@router.get(
    "/api/content/reading/state",
    response_model=ReadingStateResponse,
    response_model_exclude_none=True,
)
async def get_reading_state(
    source_id: str,
    response: Response,
    include_collocation_bootstrap: bool = False,
    collocation_anchor_index: int | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    managed_files: Annotated[ManagedFiles | None, Depends(get_managed_files)] = None,
    read_stack: Annotated[AsyncExitStack, Depends(get_content_read_stack)] = None,
):
    response.headers["Cache-Control"] = "no-store"
    admitted_epub_read = None
    parsed = parse_source_id(source_id)
    if (
        managed_files is not None
        and parsed is not None
        and parsed.source_type == "epub"
    ):
        admitted_epub_read = await managed_epub_read.resolve_managed_epub_read(
            db, user_id=user_id, source_id=source_id
        )
        # Account admission must not depend on the content-only core lane.
        if admitted_epub_read is not None:
            await _close_content_db_session_before_file_work(db)
            return epub_state_response.epub_state_response(
                managed_files,
                admitted_epub_read,
                requested_source_id=source_id,
                user_id=user_id,
                session_factory=session_factory,
                include_collocation_bootstrap=include_collocation_bootstrap,
                collocation_anchor_index=collocation_anchor_index,
            )
    payload = await _read_reading_projection_source(
        source_id=source_id,
        user_id=user_id,
        db=db,
        state=True,
        include_sentences=False,
        include_collocation_bootstrap=include_collocation_bootstrap,
        collocation_anchor_index=collocation_anchor_index,
        session_factory=session_factory,
        managed_files=managed_files,
        read_stack=read_stack,
        admitted_epub_read=admitted_epub_read,
    )
    await _close_content_db_session_before_file_work(db)
    return await run_in_threadpool(project_reading_state, payload, source_id)


@router.get("/api/content/asset")
async def get_content_asset(
    source_id: str,
    path: str,
    document_revision: str | None = None,
    range_header: str | None = Header(default=None, alias="Range"),
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    is_head: bool = False,
    if_none_match: str | None = Header(default=None, alias="If-None-Match"),
    if_range: str | None = Header(default=None, alias="If-Range"),
    managed_files: Annotated[ManagedFiles | None, Depends(get_managed_files)] = None,
    read_stack: Annotated[AsyncExitStack, Depends(get_content_read_stack)] = None,
    original: bool = False,
):
    """Return asset bytes for a source item (image/audio dependent on provider)."""
    parsed = parse_source_id(source_id)
    if not parsed:
        raise HTTPException(status_code=400, detail="Invalid source_id format")
    normalized_range_header = range_header if isinstance(range_header, str) else None

    if original:
        if parsed.source_type != SourceType.COMIC.value:
            raise HTTPException(
                status_code=400, detail="Original requires a comic page"
            )
        managed_comic_read.validate_original_request(path, document_revision)

    if parsed.source_type == SourceType.COMIC.value:
        managed_id = (
            await resolve_managed_comic_item_id(
                db, item_id=parsed.item_id, user_id=user_id
            )
            if managed_files is not None
            else None
        )
        if managed_id is not None:
            read = await managed_comic_read.resolve_comic_read(
                db,
                user_id=user_id,
                item_id=managed_id,
                source_id=source_id,
                revision=document_revision,
                path=path,
            )
            await _close_content_db_session_before_file_work(db)
            if original:
                return await managed_comic_read.comic_original_response(
                    managed_files, read, is_head=is_head
                )
            if path in {"cover-thumb", "cover-large"}:
                return await managed_byte_response(
                    read.image,
                    managed_files,
                    method="HEAD" if is_head else "GET",
                    range_header=normalized_range_header,
                    if_none_match=if_none_match
                    if isinstance(if_none_match, str)
                    else None,
                    if_range=if_range if isinstance(if_range, str) else None,
                )
            async with AsyncExitStack() as temporary:
                return await managed_comic_read.comic_image_response(
                    managed_files,
                    read,
                    read_stack if read_stack is not None else temporary,
                    is_head=is_head,
                    retained_content_key=(
                        page_image_content_key(source_id, path, document_revision)
                        if document_revision and path.startswith("pages/")
                        else None
                    ),
                    if_none_match=if_none_match
                    if isinstance(if_none_match, str)
                    else None,
                )
        if original:
            # The legacy display path may reopen an archive or optimize a page.
            raise managed_comic_read.comic_error("content.not_found", 404)
        if path == "cover-thumb":
            cover_metadata = await get_indexed_comic_cover_thumbnail_metadata(
                db,
                item_id=parsed.item_id,
                user_id=user_id,
            )
            await _close_content_db_session_before_file_work(db)
            indexed_result = await run_in_threadpool(
                get_comic_cover_thumbnail_asset, cover_metadata
            )
            if indexed_result is not None:
                image_data, content_type = indexed_result
                return Response(
                    content=image_data,
                    media_type=content_type,
                    headers={"Cache-Control": _comic_asset_cache_control(path)},
                )

        resolved = await resolve_indexed_comic_filename(
            db,
            item_id=parsed.item_id,
            user_id=user_id,
        )
        if not resolved:
            raise HTTPException(
                status_code=404, detail="Comic not found or not accessible"
            )
        provider_item_id = _comic_provider_item_id(parsed.item_id, resolved)
        provider = ComicProvider()
        if path == "cover-thumb":
            await _close_content_db_session_before_file_work(db)
            result = await run_in_threadpool(
                provider.get_cover_thumbnail,
                resolved,
                item_id=provider_item_id,
            )
            if result is None:
                raise HTTPException(status_code=404, detail="Comic cover not found")
            image_data, content_type = result
            return Response(
                content=image_data,
                media_type=content_type,
                headers={"Cache-Control": _comic_asset_cache_control(path)},
            )
        await _close_content_db_session_before_file_work(db)
        try:
            image_data, content_type = await run_in_threadpool(
                provider.get_image,
                resolved,
                path,
                item_id=provider_item_id,
                **(
                    {"expected_document_revision": document_revision}
                    if document_revision
                    else {}
                ),
            )
        except ComicDocumentRevisionChanged as exc:
            raise HTTPException(status_code=409, detail=exc.detail) from exc
        except ComicArchiveError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if document_revision and path.startswith("pages/"):
            return await retained_image_response(
                image_data,
                content_type,
                key=page_image_content_key(source_id, path, document_revision),
                is_head=is_head,
                if_none_match=if_none_match if isinstance(if_none_match, str) else None,
            )
        return Response(
            content=image_data,
            media_type=content_type,
            headers={"Cache-Control": _comic_asset_cache_control(path)},
        )

    if parsed.source_type == SourceType.PDF.value:
        if (
            path != "document"
            and not path.startswith("pages/")
            and not path.startswith("page-thumbnails/")
        ):
            raise HTTPException(status_code=400, detail="Invalid PDF asset path")
        provider = PdfProvider()
        resource = await content_index_query_service.resolve_indexed_pdf_resource(
            db,
            user_id=user_id,
            item_reference=parsed.item_id,
        )
        if not resource:
            raise HTTPException(
                status_code=404, detail="PDF not found or not accessible"
            )
        content_index_query_service.require_pdf_document_revision(
            resource,
            document_revision,
        )
        if resource.managed_item_id is not None:
            document = await managed_pdf_read.resolve_pdf_resource(
                db,
                user_id=user_id,
                item_id=resource.managed_item_id,
                revision=resource.document_revision,
            )
            await _close_content_db_session_before_file_work(db)
            files = managed_pdf_read.require_pdf_files(managed_files)
            if path == "document":
                return await managed_byte_response(
                    document,
                    files,
                    method="HEAD" if is_head else "GET",
                    range_header=normalized_range_header,
                    if_none_match=if_none_match
                    if isinstance(if_none_match, str)
                    else None,
                    if_range=if_range if isinstance(if_range, str) else None,
                )
            try:
                image_data, content_type = await managed_pdf_read.pdf_page_image(
                    files, document, path=path, page_count=resource.page_count
                )
            except PdfRuntimeBusyError as exc:
                raise _pdf_runtime_busy(exc) from exc
            if document_revision and path.startswith("pages/"):
                return await retained_image_response(
                    image_data,
                    content_type,
                    key=page_image_content_key(source_id, path, document_revision),
                    is_head=is_head,
                    if_none_match=if_none_match
                    if isinstance(if_none_match, str)
                    else None,
                )
            return Response(
                content=b"" if is_head else image_data,
                media_type=content_type,
                headers={
                    "Cache-Control": "private, no-store",
                    "Content-Length": str(len(image_data)),
                },
            )
        provider_item_id = _pdf_provider_item_id(parsed.item_id, resource.filename)
        await _close_content_db_session_before_file_work(db)
        if path == "document":
            try:
                pdf_path = await run_in_threadpool(
                    provider.get_document_file,
                    resource.filename,
                    item_id=provider_item_id,
                )
            except (FileNotFoundError, ValueError) as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            try:
                return await run_in_threadpool(
                    _serve_pdf_document_asset,
                    Path(pdf_path),
                    range_header=normalized_range_header,
                    is_head=is_head,
                    document_revision=resource.document_revision,
                    expected_source_size_bytes=resource.source_size_bytes,
                    expected_source_mtime_ns=resource.source_mtime_ns,
                )
            except PdfDocumentRevisionMismatchError as exc:
                raise content_index_query_service.pdf_revision_changed_error(
                    resource
                ) from exc
        try:
            image_data, content_type = await run_in_threadpool(
                provider.get_page_image,
                resource.filename,
                path,
                item_id=provider_item_id,
                expected_document_revision=resource.document_revision,
                expected_source_size_bytes=resource.source_size_bytes,
                expected_source_mtime_ns=resource.source_mtime_ns,
            )
        except PdfDocumentRevisionMismatchError as exc:
            raise content_index_query_service.pdf_revision_changed_error(
                resource
            ) from exc
        except PdfRuntimeBusyError as exc:
            raise _pdf_runtime_busy(exc) from exc
        except (FileNotFoundError, IndexError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        revision_addressed = document_revision == resource.document_revision
        if revision_addressed and path.startswith("pages/"):
            return await retained_image_response(
                image_data,
                content_type,
                key=page_image_content_key(source_id, path, resource.document_revision),
                is_head=is_head,
                if_none_match=if_none_match if isinstance(if_none_match, str) else None,
            )
        return Response(
            content=image_data,
            media_type=content_type,
            headers={
                "Cache-Control": (
                    "private, max-age=31536000, immutable"
                    if revision_addressed
                    else "private, no-cache"
                ),
                "ETag": _pdf_document_etag(resource.document_revision),
            },
        )

    if parsed.source_type == LOCAL_BOOK_SOURCE_TYPE:
        item = await source_subscription_service.get_accessible_local_book_source_item(
            db,
            user_id=user_id,
            local_book_id=parsed.item_id,
        )
        if item is None:
            raise HTTPException(status_code=404, detail="Local book cover not found")
        detail = source_item_detail(item)
        if detail.get("storage_mode") == "managed":
            cover = await managed_cover_read.resolve_book_cover(
                db, user_id=user_id, item=item, path=path, revision=document_revision
            )
            await _close_content_db_session_before_file_work(db)
            return await managed_cover_read.book_cover_response(
                managed_files,
                cover,
                is_head=is_head,
                stack=read_stack,
                range_header=normalized_range_header,
                if_none_match=if_none_match if isinstance(if_none_match, str) else None,
                if_range=if_range if isinstance(if_range, str) else None,
            )
        cover_metadata = (
            dict(detail["cover"]) if isinstance(detail.get("cover"), dict) else None
        )
        await _close_content_db_session_before_file_work(db)
        result = await run_in_threadpool(
            get_local_book_cover_asset,
            parsed.item_id,
            path,
            cover_metadata=cover_metadata,
        )
        if result is None:
            raise HTTPException(status_code=404, detail="Local book cover not found")
        image_data, content_type = result
        return Response(
            content=image_data,
            media_type=content_type,
            headers={
                "Cache-Control": _local_book_cover_cache_control(
                    path,
                    cover_metadata,
                )
            },
        )

    if parsed.source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported source_type for asset endpoint: {parsed.source_type}",
        )

    try:
        asset_path = resolve_document_href("", path)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid EPUB asset path") from None

    if managed_files is not None:
        indexed = await content_index_query_service.resolve_indexed_epub_asset_resource(
            db, source_id, user_id=user_id
        )
        if indexed is not None and indexed.managed_item_id is not None:
            if (
                document_revision is not None
                and document_revision != indexed.artifact_key
            ):
                raise managed_epub_read.epub_error("content.revision_changed", 409)
            resource = await managed_epub_read.resolve_epub_resource(
                db, user_id=user_id, indexed=indexed, key=image_resource_key(asset_path)
            )
            await _close_content_db_session_before_file_work(db)
            return await managed_epub_read.epub_image_response(
                managed_files,
                resource,
                is_head=is_head,
                if_none_match=if_none_match if isinstance(if_none_match, str) else None,
            )

    await _close_content_db_session_before_file_work(db)
    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        session_factory,
        user_id=user_id,
        item_reference=parsed.item_id,
        source_id=source_id,
    )
    if not resolved:
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")

    active_artifact_key = (
        await content_index_query_service.resolve_indexed_epub_artifact_key(
            db, user_id=user_id, item_reference=parsed.item_id
        )
    )
    if not active_artifact_key or (
        document_revision is not None and document_revision != active_artifact_key
    ):
        raise HTTPException(
            status_code=409, detail="EPUB image revision changed; reopen the book"
        )
    await _close_content_db_session_before_file_work(db)
    return await run_in_threadpool(
        get_epub_image,
        filename=resolved,
        image_path=asset_path,
        expected_artifact_key=active_artifact_key,
    )


@router.head("/api/content/asset")
async def head_content_asset(
    source_id: str,
    path: str,
    document_revision: str | None = None,
    range_header: str | None = Header(default=None, alias="Range"),
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    if_none_match: str | None = Header(default=None, alias="If-None-Match"),
    if_range: str | None = Header(default=None, alias="If-Range"),
    managed_files: Annotated[ManagedFiles | None, Depends(get_managed_files)] = None,
    read_stack: Annotated[AsyncExitStack, Depends(get_content_read_stack)] = None,
    original: bool = False,
):
    return await get_content_asset(
        source_id,
        path,
        document_revision=document_revision,
        range_header=range_header,
        user_id=user_id,
        db=db,
        original=original,
        is_head=True,
        session_factory=session_factory,
        if_none_match=if_none_match,
        if_range=if_range,
        managed_files=managed_files,
        read_stack=read_stack,
    )


async def get_article_content(
    source_id: str,
    include_sentences: bool = True,
    include_collocation_bootstrap: bool = False,
    collocation_anchor_index: Optional[int] = None,
    book_code: Optional[str] = None,
    min_sequence: Optional[int] = None,
    max_sequence: Optional[int] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    include_learning_state: bool = True,
    strict_state: bool = False,
    include_lookup_highlight_indices: bool = False,
    release_read_session: bool = False,
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    managed_files: ManagedFiles | None = None,
    read_stack: AsyncExitStack | None = None,
    admitted_epub_read: managed_epub_read.EpubRead | None = None,
):
    """Get full article content by source_id."""
    try:
        managed_read = admitted_epub_read or (
            await managed_epub_read.resolve_managed_epub_read(
                db, user_id=user_id, source_id=source_id
            )
            if managed_files is not None
            else None
        )
        if managed_read is not None:
            # Keep request identity in the outer core/state endpoint, but project
            # and overlay only the persisted canonical unit chosen by its owner.
            source_id = managed_read.source_id
        requested = parse_source_id(source_id)
        if (
            managed_read is None
            and requested is not None
            and requested.source_type == SourceType.EPUB.value
            and "@u" in source_id
            and int(requested.unit_model_version or 1) < EPUB_UNIT_MODEL_VERSION
        ):
            progress_metadata = (
                await content_progress_service.resolve_content_unit_progress_metadata(
                    db,
                    user_id=user_id,
                    source_type=SourceType.EPUB.value,
                    source_id=source_id,
                )
            )
            source_id = progress_metadata.canonical_source_id
        parsed = parse_epub_source_id(source_id)
        if not parsed:
            raise HTTPException(
                status_code=400,
                detail="Invalid source_id format. Expected: epub:{item_id}:{index}",
            )

        filename, chapter_index = parsed

        if managed_read is not None:
            resolved = managed_read.indexed.filename
            active_artifact_key = managed_read.indexed.artifact_key
            await _close_content_db_session_before_file_work(db)
        else:
            await _close_content_db_session_before_file_work(db)
            resolved = (
                await source_subscription_service.resolve_user_accessible_epub_filename(
                    session_factory,
                    user_id=user_id,
                    item_reference=filename,
                    source_id=source_id,
                )
            )
            if not resolved:
                raise HTTPException(
                    status_code=404, detail="EPUB not found or not accessible"
                )
            active_artifact_key = (
                await content_index_query_service.resolve_indexed_epub_artifact_key(
                    db,
                    user_id=user_id,
                    item_reference=filename,
                )
            )
        if not active_artifact_key:
            migration_blocker = await content_index_query_service.resolve_indexed_epub_migration_blocker(
                db,
                user_id=user_id,
                item_reference=filename,
            )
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
            await _trigger_epub_reindex("missing_active_epub_artifact")
            raise HTTPException(
                status_code=409,
                detail="EPUB parsed artifact is not active; reindexing is required",
            )

        can_use_cache = hasattr(db, "execute")
        core_cache_key = cache_service.namespaced(
            "content",
            "bundle_core",
            "schema",
            str(_BUNDLE_CORE_SCHEMA_VERSION),
            "sid",
            source_id,
            "artifact",
            active_artifact_key,
            "inc",
            "1" if include_sentences else "0",
        )
        if release_read_session:
            await _close_content_db_session_before_file_work(db)
        if managed_read is not None:
            # No unaccounted decoded cache: exact compressed reads share the App
            # byte budget; request memory stays admitted through response teardown.
            async with AsyncExitStack() as temporary:
                bundle = await managed_epub_read.epub_bundle(
                    managed_files,
                    managed_read,
                    read_stack if read_stack is not None else temporary,
                )
                core_cached = await managed_files.work.run(
                    _build_core_bundle_payload,
                    bundle,
                    include_sentences=include_sentences,
                )
        else:
            core_cached = await _build_epub_core_bundle_payload(
                core_cache_key=core_cache_key,
                resolved_filename=resolved,
                chapter_index=chapter_index,
                include_sentences=include_sentences,
                can_use_cache=can_use_cache,
                expected_artifact_key=active_artifact_key,
            )

        result = dict(core_cached)

        if managed_read is not None:
            # File work may outlive withdrawal or index activation. Re-admit this
            # exact item/canonical unit/publication before any core 200/304 or
            # personal overlay; never hydrate the whole accessible library here.
            await managed_epub_read.recheck_managed_epub_read(
                db, user_id=user_id, read=managed_read
            )
            await _close_content_db_session_before_file_work(db)

        if not include_learning_state:
            return result

        if release_read_session and managed_read is None:
            # Index activation may have happened during the artifact read. Never
            # attach migrated progress/learning state to another generation's text.
            current_key = (
                await content_index_query_service.resolve_indexed_epub_artifact_key(
                    db, user_id=user_id, item_reference=filename
                )
            )
            if current_key != active_artifact_key:
                raise HTTPException(status_code=409, detail="Reading content changed")

        if book_code:
            try:
                from app.services.learning.word_list_service import word_list_service

                highlights = await word_list_service.identify_words_in_text(
                    text=result.get("full_text") or "",
                    book_code=book_code,
                    user_id=user_id,
                    min_sequence=min_sequence,
                    max_sequence=max_sequence,
                )
                result["highlights"] = highlights
            except Exception as exc:
                report_exception(
                    logger,
                    "content.highlight_identification.failed",
                    exc,
                    level=logging.WARNING,
                )

        content_ver = await cache_service.get_version("content", user_id)
        overlay_source_id = str(result.get("id") or source_id)
        overlay_language = await content_bundle_overlay_service.overlay_language(
            db, user_id, (result.get("metadata") or {}).get("content_language")
        )
        overlay_cache_key = cache_service.namespaced(
            "content",
            "bundle_overlay",
            "v3",
            overlay_language or "unsupported",
            "u",
            user_id,
            "ver",
            str(content_ver),
            "sid",
            overlay_source_id,
        )
        overlay_cached = await cache_service.get(overlay_cache_key)
        if overlay_cached is None:
            try:
                overlay_cached = (
                    await content_bundle_overlay_service.build_study_overlay_for_source(
                        db=db,
                        user_id=user_id,
                        source_id=overlay_source_id,
                        learning_language=overlay_language,
                    )
                )
                await cache_service.set(
                    overlay_cache_key, overlay_cached, ttl_seconds=30
                )
            except Exception as exc:
                report_exception(
                    logger,
                    "content.study_highlights_fetch.failed",
                    exc,
                )
                if strict_state:
                    raise HTTPException(
                        status_code=503, detail="Reading state unavailable"
                    ) from exc
                overlay_cached = {
                    "study_highlights": [],
                    "unclear_sentences": [],
                    "lookup_count": 0,
                    "lookup_count_capped": False,
                }

        result["study_highlights"] = overlay_cached.get("study_highlights", [])
        if include_lookup_highlight_indices:
            result["lookup_highlight_indices"] = overlay_cached.get(
                "lookup_highlight_indices"
            )
        result["unclear_sentences"] = overlay_cached.get("unclear_sentences", [])

        try:
            progress_total = _get_progress_total_from_bundle_payload(result)
            resume_metadata = (
                await content_bundle_overlay_service.fetch_resume_overlay_metadata(
                    db=db,
                    user_id=user_id,
                    source_id=result.get("id") or source_id,
                    progress_total=progress_total,
                )
            )
            if resume_metadata:
                metadata = dict(result.get("metadata") or {})
                metadata.update(resume_metadata)
                result["metadata"] = metadata
        except Exception as exc:
            report_exception(
                logger,
                "content.reading_cursor_fetch.failed",
                exc,
                level=logging.WARNING,
            )
            if strict_state:
                raise HTTPException(
                    status_code=503, detail="Reading state unavailable"
                ) from exc

        try:
            indexed_navigation = (
                await reading_bootstrap_service.fetch_indexed_reader_navigation(
                    db,
                    str(result.get("id") or source_id),
                )
            )
            result["reader_bootstrap"] = (
                reading_bootstrap_service.build_reader_bootstrap(
                    payload=result,
                    source_id=source_id,
                    core_revision=active_artifact_key,
                    study_revision=f"content:{content_ver}",
                    lookup_count=int(overlay_cached.get("lookup_count") or 0),
                    lookup_count_capped=bool(
                        overlay_cached.get("lookup_count_capped", False)
                    ),
                    indexed_navigation=indexed_navigation,
                )
            )
        except Exception as exc:
            report_exception(
                logger,
                "content.reader_bootstrap.failed",
                exc,
                level=logging.WARNING,
            )
            if strict_state:
                raise HTTPException(
                    status_code=503, detail="Reading state unavailable"
                ) from exc

        if include_collocation_bootstrap and _supports_collocation_bootstrap(result):
            try:
                metadata = (
                    result.get("metadata")
                    if isinstance(result.get("metadata"), dict)
                    else {}
                )
                snapshot = await collocation_bootstrap_service.build_cached_snapshot(
                    db=db,
                    sentences=_get_sentence_texts_from_bundle_payload(result),
                    learning_language=overlay_language,
                    anchor_hint=collocation_anchor_index,
                    resume_anchor=metadata.get("resume_anchor"),
                )
                if snapshot is not None:
                    result["collocation_bootstrap"] = snapshot.model_dump(
                        mode="json",
                        exclude_none=True,
                    )
            except Exception as exc:
                report_exception(
                    logger,
                    "content.collocation_bootstrap_fetch.failed",
                    exc,
                    level=logging.WARNING,
                )

        return result

    except (ApplicationError, HTTPException):
        raise
    except EpubArtifactConsistencyError as exc:
        await _trigger_epub_reindex("epub_artifact_consistency_failure")
        raise HTTPException(
            status_code=409,
            detail="EPUB parsed artifact is inconsistent; reindexing is required",
        ) from exc
    except (IndexError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def get_epub_image(
    filename: str, image_path: str, *, expected_artifact_key: str | None = None
):
    """Serve an image from an EPUB file."""
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()

        result = (
            provider.get_image(
                filename, image_path, expected_artifact_key=expected_artifact_key
            )
            if expected_artifact_key
            else provider.get_image(filename, image_path)
        )
        if result is None:
            raise HTTPException(
                status_code=404, detail=f"Image not found: {image_path}"
            )

        image_data, content_type = result
        return Response(
            content=image_data,
            media_type=content_type,
            headers={"Cache-Control": "private, no-cache", "Vary": "Authorization"},
        )
    except SourceSnapshotSizeLimitError as exc:
        raise HTTPException(
            status_code=413, detail="EPUB image source exceeds the supported size"
        ) from exc
    except EpubArtifactConsistencyError as exc:
        raise HTTPException(
            status_code=409, detail="EPUB image revision changed; reopen the book"
        ) from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
