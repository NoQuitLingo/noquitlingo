from __future__ import annotations

import asyncio
from app.language_core import normalize_tag
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
import inspect
from typing import Callable, Literal

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.content_schemas import (
    ContentOcrDiagnostics,
    ContentOcrResponse,
    ContentOcrResult,
    ContentOcrTarget,
    ContentOcrTriggerPolicy,
    SourceType,
)
from app.services.content.comic.comic_asset_service import (
    resolve_indexed_comic_filename,
    resolve_managed_comic_item_id,
    lock_indexed_comic_publication,
)
from app.services.content.index import content_index_query_service
from app.services.content.comic import managed_comic_read
from app.services.content.reading import managed_pdf_read
from app.services.core.managed_files import ManagedFiles
from app.services.content.ocr.cache_store import InMemoryContentOcrCacheStore
from app.services.content.ocr.providers import ContentOcrFileInput
from app.services.content.ocr.result_store import ContentOcrResultStore
from app.services.content.ocr.paddle_vl_normalizer import can_reuse_paddle_vl_result
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.comic.revision import ComicDocumentRevisionChanged
from app.services.content_providers.pdf.provider import PdfProvider
from app.services.content_providers.pdf.runtime import PdfRuntimeBusyError
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_strict_source_id
from app.services.transcription.job_limiter import BoundedJobLimiter


class ContentOcrError(Exception):
    status_code = 500


class ContentOcrBadRequest(ContentOcrError):
    status_code = 400


class ContentOcrNotFound(ContentOcrError):
    status_code = 404


class ContentOcrUnavailable(ContentOcrError):
    status_code = 503


class ContentOcrOverloaded(ContentOcrError):
    status_code = 429

    def __init__(self, message: str | None = None) -> None:
        overload_message = message or "OCR processing is busy; retry later."
        super().__init__(overload_message)
        self.retry_after_seconds = max(1, int(settings.CONTENT_OCR_RETRY_AFTER_SECONDS))
        self.detail = {
            "code": "content_ocr_overloaded",
            "message": overload_message,
            "retry_after_seconds": self.retry_after_seconds,
        }


class ContentOcrPdfRuntimeBusy(ContentOcrUnavailable):
    def __init__(self, exc: PdfRuntimeBusyError) -> None:
        super().__init__(str(exc))
        self.retry_after_seconds = exc.retry_after_seconds
        self.detail = exc.detail


class ContentOcrRevisionRequired(ContentOcrBadRequest):
    def __init__(self) -> None:
        super().__init__("document_revision is required for PDF OCR")
        self.detail = {
            "code": "pdf_revision_required",
            "message": "document_revision is required for PDF OCR.",
        }


class ContentOcrRevisionChanged(ContentOcrError):
    status_code = 409

    def __init__(
        self, current_document_revision: str, *, source_type: str = "pdf"
    ) -> None:
        super().__init__("Document revision changed")
        self.detail = {
            "code": f"{source_type}_revision_changed",
            "message": "Document revision changed; reload the document.",
            "current_document_revision": current_document_revision,
        }


@dataclass(frozen=True)
class ResolvedContentOcrTarget:
    source_type: str
    source_id: str
    item_id: str
    filename: str
    provider_item_id: str | None
    page_index: int
    target: ContentOcrTarget
    document_revision: str | None = None
    source_size_bytes: int | None = None
    source_mtime_ns: int | None = None
    managed_item_id: int | None = None
    language_hint: str | None = None
    managed_page_count: int | None = None

    @property
    def asset_path(self) -> str:
        return f"pages/{self.page_index}"


content_ocr_scan_limiter = BoundedJobLimiter(
    max_concurrent=settings.CONTENT_OCR_MAX_CONCURRENT_SCANS,
    max_queued=settings.CONTENT_OCR_MAX_QUEUED_SCANS,
)


def ocr_language_hint(tag: str | None) -> str | None:
    code = normalize_tag(tag)
    return code if code != "und" else None


class ContentOcrService:
    def __init__(
        self,
        *,
        comic_provider_factory: Callable[[], object] = ComicProvider,
        pdf_provider_factory: Callable[[], object] = PdfProvider,
        ocr_provider=None,
        cache_store: InMemoryContentOcrCacheStore | None = None,
        result_store: ContentOcrResultStore | None = None,
        scan_limiter: BoundedJobLimiter | None = None,
        scan_queue_timeout_seconds: float | None = None,
        managed_files: ManagedFiles | None = None,
    ) -> None:
        self._files = managed_files
        self._comic_provider_factory = comic_provider_factory
        self._pdf_provider_factory = pdf_provider_factory
        self._ocr_provider = ocr_provider
        self._cache_store = cache_store or InMemoryContentOcrCacheStore()
        self._result_store = result_store or ContentOcrResultStore()
        self._scan_limiter = scan_limiter or content_ocr_scan_limiter
        self._scan_queue_timeout_seconds = max(
            0.001,
            float(
                scan_queue_timeout_seconds
                if scan_queue_timeout_seconds is not None
                else settings.CONTENT_OCR_SCAN_QUEUE_TIMEOUT_SECONDS
            ),
        )

    async def get_status(
        self,
        *,
        source_id: str,
        target: ContentOcrTarget,
        user_id: str,
        db,
        expected_document_revision: str | None = None,
    ) -> ContentOcrResponse:
        resolved = await self._resolve_target(source_id, target, db, user_id=user_id)
        self._require_expected_document_revision(resolved, expected_document_revision)
        stored = await self._result_store.get_latest(
            db, user_id=user_id, resolved=resolved
        )
        await self._close_db_before_provider_work(db)
        if stored is not None:
            await self._cache_store.set(
                self._cache_key(resolved, user_id=user_id),
                stored,
            )
            return ContentOcrResponse(
                status=stored.status,
                source_id=resolved.source_id,
                target=resolved.target,
                result=stored,
            )
        cached = await self._cache_store.get(self._cache_key(resolved, user_id=user_id))
        if cached is not None:
            return ContentOcrResponse(
                status=cached.status,
                source_id=resolved.source_id,
                target=resolved.target,
                result=cached,
            )
        return ContentOcrResponse(
            status="missing",
            source_id=resolved.source_id,
            target=resolved.target,
        )

    async def scan(
        self,
        *,
        source_id: str,
        target: ContentOcrTarget,
        trigger: Literal[
            "manual_current_target",
            "on_overlay_enabled",
            "prefetch_adjacent",
            "manual_item_batch",
        ],
        user_id: str,
        db,
        force: bool = False,
        expected_document_revision: str | None = None,
    ) -> ContentOcrResponse:
        if trigger != "manual_current_target":
            raise ContentOcrBadRequest(
                "Only current-target OCR scans are available in v1"
            )
        resolved = await self._resolve_target(source_id, target, db, user_id=user_id)
        self._require_expected_document_revision(resolved, expected_document_revision)
        return await self._scan_resolved_target(
            resolved,
            user_id=user_id,
            db=db,
            force=force,
            trigger_policy=ContentOcrTriggerPolicy(
                default="manual_current_target",
                allowed=["manual_current_target"],
                phase2_allowed=["manual_item_batch"],
            ),
        )

    async def scan_page_for_job(
        self,
        *,
        expected_language_hint: str | None = None,
        source_id: str,
        page_index: int,
        user_id: str,
        db,
        force: bool = False,
        expected_document_revision: str | None = None,
    ) -> ContentOcrResponse:
        target = ContentOcrTarget(kind="page", id=str(page_index), index=page_index)
        resolved = await self._resolve_comic_target(
            source_id, target, db, user_id=user_id
        )
        self._require_expected_document_revision(resolved, expected_document_revision)
        if expected_language_hint and expected_language_hint != (
            resolved.language_hint or "und"
        ):
            raise ContentOcrRevisionChanged(
                resolved.document_revision or "", source_type="comic"
            )
        return await self._scan_resolved_target(
            resolved,
            user_id=user_id,
            db=db,
            force=force,
            trigger_policy=ContentOcrTriggerPolicy(
                default="manual_item_batch",
                allowed=["manual_current_target"],
                phase2_allowed=["manual_item_batch"],
            ),
        )

    async def _scan_resolved_target(
        self,
        resolved: ResolvedContentOcrTarget,
        *,
        user_id: str,
        db,
        trigger_policy: ContentOcrTriggerPolicy,
        force: bool = False,
    ) -> ContentOcrResponse:
        cache_key = self._cache_key(resolved, user_id=user_id)
        if not force:
            stored = await self._result_store.get_latest(
                db, user_id=user_id, resolved=resolved
            )
            await self._close_db_before_provider_work(db)
            # Provider creation is lazy and does not load a model. Respect an
            # injected provider as well as the configured provider for jobs.
            provider = getattr(self._get_ocr_provider(), "paddle_vl_provider", None)
            if stored is not None and can_reuse_paddle_vl_result(
                stored.engine_signature, provider=provider
            ):
                await self._cache_store.set(cache_key, stored)
                return ContentOcrResponse(
                    status=stored.status,
                    source_id=resolved.source_id,
                    target=resolved.target,
                    result=stored,
                )
            cached = await self._cache_store.get(cache_key)
            if cached is not None and can_reuse_paddle_vl_result(
                cached.engine_signature, provider=provider
            ):
                return ContentOcrResponse(
                    status=cached.status,
                    source_id=resolved.source_id,
                    target=resolved.target,
                    result=cached,
                )
        else:
            await self._close_db_before_provider_work(db)

        reservation = self._scan_limiter.try_reserve()
        if reservation is None:
            raise ContentOcrOverloaded()
        try:
            try:
                await asyncio.wait_for(
                    reservation.wait_for_start(),
                    timeout=self._scan_queue_timeout_seconds,
                )
            except TimeoutError as exc:
                raise ContentOcrOverloaded() from exc
            return await self._perform_resolved_scan(
                resolved,
                user_id=user_id,
                db=db,
                cache_key=cache_key,
                trigger_policy=trigger_policy,
            )
        finally:
            await reservation.release()

    @asynccontextmanager
    async def _scan_image(self, resolved, *, user_id, db):
        if resolved.managed_item_id is not None:
            # Re-admit after the scan queue wait, before exposing bytes to OCR.
            # Keep the exact original page/file leased until the provider drains.
            async with AsyncExitStack() as stack:
                if resolved.source_type == SourceType.COMIC.value:
                    read = await managed_comic_read.resolve_comic_read(
                        db,
                        user_id=user_id,
                        item_id=resolved.managed_item_id,
                        source_id=resolved.source_id,
                        revision=resolved.document_revision,
                        path=resolved.asset_path,
                    )
                    await self._close_db_before_provider_work(db)
                    path, media_type = await managed_comic_read.comic_original_file(
                        self._files, read, stack
                    )
                    image = ContentOcrFileInput(path, self._files.work), media_type
                else:
                    document = await managed_pdf_read.resolve_pdf_resource(
                        db,
                        user_id=user_id,
                        item_id=resolved.managed_item_id,
                        revision=resolved.document_revision,
                    )
                    await self._close_db_before_provider_work(db)
                    try:
                        image = await managed_pdf_read.pdf_page_image(
                            self._files,
                            document,
                            path=resolved.asset_path,
                            page_count=resolved.managed_page_count,
                        )
                    except PdfRuntimeBusyError as exc:
                        raise ContentOcrPdfRuntimeBusy(exc) from exc
                yield image
            return
        try:
            if resolved.source_type == SourceType.COMIC.value:
                provider = self._comic_provider_factory()
                image_bytes, media_type = await run_in_threadpool(
                    provider.get_image,
                    resolved.filename,
                    resolved.asset_path,
                    item_id=resolved.provider_item_id,
                    expected_document_revision=resolved.document_revision,
                )
            elif resolved.source_type == SourceType.PDF.value:
                provider = self._pdf_provider_factory()
                image_bytes, media_type = await run_in_threadpool(
                    provider.get_page_image,
                    resolved.filename,
                    resolved.asset_path,
                    item_id=resolved.provider_item_id,
                    expected_document_revision=resolved.document_revision,
                    expected_source_size_bytes=resolved.source_size_bytes,
                    expected_source_mtime_ns=resolved.source_mtime_ns,
                )
            else:
                raise ContentOcrBadRequest("Unsupported OCR source type")
        except ComicDocumentRevisionChanged as exc:
            raise ContentOcrRevisionChanged(
                exc.current_document_revision or resolved.document_revision or "",
                source_type="comic",
            ) from exc
        except PdfRuntimeBusyError as exc:
            raise ContentOcrPdfRuntimeBusy(exc) from exc
        except (ComicArchiveError, FileNotFoundError, IndexError, ValueError) as exc:
            raise ContentOcrBadRequest(str(exc)) from exc

        yield image_bytes, media_type

    async def _perform_resolved_scan(
        self,
        resolved: ResolvedContentOcrTarget,
        *,
        user_id: str,
        db,
        cache_key: str,
        trigger_policy: ContentOcrTriggerPolicy,
    ) -> ContentOcrResponse:
        async with self._scan_image(resolved, user_id=user_id, db=db) as image:
            from app.services.usage.media import scan_with_usage

            provider_result = await scan_with_usage(
                self._get_ocr_provider(),
                *image,
                language_hint=resolved.language_hint,
                mode="ocr",
            )
        del image
        if (
            resolved.source_type == SourceType.COMIC.value
            and resolved.document_revision
        ):
            current = await self._resolve_comic_target(
                resolved.source_id, resolved.target, db, user_id=user_id
            )
            if current.document_revision != resolved.document_revision:
                raise ContentOcrRevisionChanged(
                    current.document_revision or "", source_type="comic"
                )
            try:
                await lock_indexed_comic_publication(
                    db,
                    item_id=resolved.item_id,
                    user_id=user_id,
                    filename=resolved.filename,
                    document_revision=resolved.document_revision,
                )
            except ComicDocumentRevisionChanged as exc:
                raise ContentOcrRevisionChanged(
                    exc.current_document_revision or "",
                    source_type="comic",
                ) from exc
            except FileNotFoundError as exc:
                raise ContentOcrNotFound("Comic not found or not accessible") from exc
        if (
            resolved.source_type == SourceType.PDF.value
            and resolved.document_revision is not None
            and hasattr(db, "execute")
        ):
            try:
                await content_index_query_service.lock_indexed_pdf_revision(
                    db,
                    user_id=user_id,
                    item_reference=resolved.item_id,
                    expected_revision=resolved.document_revision,
                )
            except HTTPException as exc:
                if isinstance(exc, ApplicationError):
                    code = exc.code
                    current_revision = exc.safe_params.get("current_document_revision")
                else:
                    detail = exc.detail if isinstance(exc.detail, dict) else {}
                    raw_code = detail.get("code")
                    code = (
                        str(raw_code).replace("_", ".")
                        if isinstance(raw_code, str)
                        else ""
                    )
                    current_revision = detail.get("current_document_revision")
                if (
                    exc.status_code == 409
                    and code == "pdf.revision.changed"
                    and isinstance(current_revision, str)
                ):
                    raise ContentOcrRevisionChanged(current_revision) from exc
                if exc.status_code == 404:
                    raise ContentOcrNotFound("PDF not found or not accessible") from exc
                raise ContentOcrBadRequest("PDF revision validation failed") from exc

        result_status = "ready" if provider_result.regions else "no_text"
        result = ContentOcrResult(
            source_type=resolved.source_type,
            source_id=resolved.source_id,
            document_revision=resolved.document_revision,
            target=resolved.target,
            status=result_status,
            image_width=provider_result.image_width,
            image_height=provider_result.image_height,
            engine_signature=provider_result.engine_signature,
            normalization_signature="content-ocr-normalizer:v1"
            + (f":lang={resolved.language_hint}" if resolved.language_hint else ""),
            generated_at=utc_now(),
            trigger_policy=trigger_policy,
            source_context={
                **(
                    {"language_hint": resolved.language_hint}
                    if resolved.language_hint
                    else {}
                ),
                "source_type": resolved.source_type,
                "source_id": resolved.source_id,
                "anchor": {"kind": "page", "index": resolved.page_index},
                **(
                    {"document_revision": resolved.document_revision}
                    if resolved.document_revision is not None
                    else {}
                ),
            },
            diagnostics=ContentOcrDiagnostics(
                latency_ms=provider_result.latency_ms,
                dropped_invalid_region_count=0,
                truncated=False,
            ),
            preprocessing_applied=provider_result.preprocessing_applied,
            transform_history=provider_result.transform_history,
            regions=provider_result.regions,
        )
        await self._result_store.save(db, user_id=user_id, result=result)
        await self._cache_store.set(cache_key, result)
        return ContentOcrResponse(
            status=result_status,
            source_id=resolved.source_id,
            target=resolved.target,
            result=result,
        )

    async def _resolve_target(
        self,
        source_id: str,
        target: ContentOcrTarget,
        db,
        *,
        user_id: str,
    ) -> ResolvedContentOcrTarget:
        parsed = parse_strict_source_id(source_id)
        if parsed is None:
            raise ContentOcrBadRequest("Invalid source_id format")
        if parsed.source_type == SourceType.COMIC.value:
            return await self._resolve_comic_target(
                source_id, target, db, user_id=user_id
            )
        if parsed.source_type == SourceType.PDF.value:
            return await self._resolve_pdf_target(
                source_id, target, db, user_id=user_id
            )
        raise ContentOcrBadRequest(
            "Content OCR v1 supports comic and PDF page targets only"
        )

    async def _resolve_comic_target(
        self,
        source_id: str,
        target: ContentOcrTarget,
        db,
        *,
        user_id: str,
    ) -> ResolvedContentOcrTarget:
        parsed = parse_strict_source_id(source_id)
        if parsed is None:
            raise ContentOcrBadRequest("Invalid source_id format")
        if parsed.source_type != SourceType.COMIC.value:
            raise ContentOcrBadRequest("Content OCR v1 supports comic targets only")
        if parsed.unit_index != 0:
            raise ContentOcrBadRequest("Comic OCR targets require unit index 0")
        if target.kind != "page":
            raise ContentOcrBadRequest("Content OCR v1 supports page targets only")

        try:
            page_index = int(target.id)
        except (TypeError, ValueError) as exc:
            raise ContentOcrBadRequest(
                "Comic OCR page target id must be an integer"
            ) from exc
        if page_index < 0:
            raise ContentOcrBadRequest("Comic OCR page target id must be non-negative")
        if target.index is not None and target.index != page_index:
            raise ContentOcrBadRequest("Comic OCR target id/index mismatch")

        resolved_filename = await resolve_indexed_comic_filename(
            db,
            item_id=parsed.item_id,
            user_id=user_id,
        )
        if not resolved_filename:
            raise ContentOcrNotFound("Comic not found or not accessible")

        normalized_target = ContentOcrTarget(
            kind="page",
            id=str(page_index),
            index=page_index,
            label=f"Page {page_index + 1}",
        )
        provider_item_id = (
            parsed.item_id if parsed.item_id != resolved_filename else None
        )
        managed_id = (
            await resolve_managed_comic_item_id(
                db, item_id=parsed.item_id, user_id=user_id
            )
            if self._files is not None
            else None
        )
        if managed_id is not None:
            read = await managed_comic_read.resolve_comic_read(
                db, user_id=user_id, item_id=managed_id, source_id=source_id
            )
            await self._close_db_before_provider_work(db)
            async with AsyncExitStack() as stack:
                manifest = await managed_comic_read.comic_manifest(
                    self._files, read, stack
                )
                metadata = manifest.metadata
                if page_index >= metadata.page_count:
                    raise ContentOcrBadRequest("Comic OCR page target is out of range")
                return ResolvedContentOcrTarget(
                    source_type="comic",
                    source_id=source_id,
                    item_id=parsed.item_id,
                    filename=resolved_filename,
                    provider_item_id=provider_item_id,
                    page_index=page_index,
                    target=normalized_target,
                    language_hint=ocr_language_hint(
                        getattr(
                            getattr(metadata, "comic_metadata", None), "language", None
                        )
                    ),
                    document_revision=metadata.revision,
                    source_size_bytes=metadata.source_size,
                    managed_item_id=managed_id,
                    managed_page_count=metadata.page_count,
                )
        await self._close_db_before_provider_work(db)
        provider = self._comic_provider_factory()
        try:
            manifest = await run_in_threadpool(
                provider.get_manifest,
                resolved_filename,
                item_id=provider_item_id,
            )
        except ComicDocumentRevisionChanged as exc:
            raise ContentOcrRevisionChanged(
                exc.current_document_revision or "", source_type="comic"
            ) from exc
        except FileNotFoundError as exc:
            raise ContentOcrNotFound("Comic not found or not accessible") from exc
        except ComicArchiveError as exc:
            raise ContentOcrBadRequest("Comic document is unavailable") from exc
        if manifest is None:
            raise ContentOcrNotFound("Comic not found or not accessible")
        if page_index >= manifest.page_count:
            raise ContentOcrBadRequest("Comic OCR page target is out of range")
        return ResolvedContentOcrTarget(
            source_type=SourceType.COMIC.value,
            source_id=f"comic:{parsed.item_id}:0",
            item_id=parsed.item_id,
            filename=resolved_filename,
            provider_item_id=provider_item_id,
            page_index=page_index,
            target=normalized_target,
            language_hint=ocr_language_hint(
                getattr(getattr(manifest, "metadata", None), "language", None)
            ),
            document_revision=manifest.fingerprint.document_revision,
            source_size_bytes=manifest.fingerprint.size_bytes,
            source_mtime_ns=manifest.fingerprint.modified_ns,
        )

    async def _resolve_pdf_target(
        self,
        source_id: str,
        target: ContentOcrTarget,
        db,
        *,
        user_id: str,
    ) -> ResolvedContentOcrTarget:
        parsed = parse_strict_source_id(source_id)
        if parsed is None:
            raise ContentOcrBadRequest("Invalid source_id format")
        if parsed.source_type != SourceType.PDF.value:
            raise ContentOcrBadRequest("Invalid PDF OCR source_id")
        if parsed.unit_index != 0:
            raise ContentOcrBadRequest("PDF OCR targets require unit index 0")
        if target.kind != "page":
            raise ContentOcrBadRequest("PDF OCR supports page targets only")

        try:
            page_index = int(target.id)
        except (TypeError, ValueError) as exc:
            raise ContentOcrBadRequest(
                "PDF OCR page target id must be an integer"
            ) from exc
        if page_index < 0:
            raise ContentOcrBadRequest("PDF OCR page target id must be non-negative")
        if target.index is not None and target.index != page_index:
            raise ContentOcrBadRequest("PDF OCR target id/index mismatch")

        provider = self._pdf_provider_factory()
        resource = None
        if hasattr(db, "execute"):
            resource = await content_index_query_service.resolve_indexed_pdf_resource(
                db,
                user_id=user_id,
                item_reference=parsed.item_id,
            )
            resolved_filename = resource.filename if resource is not None else None
        else:
            resolved_filename = await run_in_threadpool(
                provider.resolve_item_reference,
                parsed.item_id,
            )
        if not resolved_filename:
            raise ContentOcrNotFound("PDF not found or not accessible")
        if resource is not None and page_index >= resource.page_count:
            raise ContentOcrBadRequest("PDF OCR page target is out of range")

        normalized_target = ContentOcrTarget(
            kind="page",
            id=str(page_index),
            index=page_index,
            label=f"Page {page_index + 1}",
        )
        provider_item_id = (
            parsed.item_id if parsed.item_id != resolved_filename else None
        )
        return ResolvedContentOcrTarget(
            source_type=SourceType.PDF.value,
            source_id=f"pdf:{parsed.item_id}:0",
            item_id=parsed.item_id,
            filename=resolved_filename,
            provider_item_id=provider_item_id,
            page_index=page_index,
            target=normalized_target,
            language_hint=ocr_language_hint(
                getattr(resource, "content_language", None)
            ),
            document_revision=(
                resource.document_revision if resource is not None else None
            ),
            source_size_bytes=(
                resource.source_size_bytes if resource is not None else None
            ),
            source_mtime_ns=(
                resource.source_mtime_ns if resource is not None else None
            ),
            managed_item_id=(
                resource.managed_item_id if resource is not None else None
            ),
            managed_page_count=(resource.page_count if resource is not None else None),
        )

    def _require_expected_document_revision(
        self,
        resolved: ResolvedContentOcrTarget,
        expected_document_revision: str | None,
    ) -> None:
        if resolved.source_type == SourceType.COMIC.value:
            if (
                expected_document_revision is not None
                and expected_document_revision != resolved.document_revision
            ):
                raise ContentOcrRevisionChanged(
                    resolved.document_revision or "", source_type="comic"
                )
            return
        if resolved.document_revision is None:
            return
        if expected_document_revision is None:
            raise ContentOcrRevisionRequired()
        normalized = expected_document_revision.strip().lower()
        digest = normalized.removeprefix("sha256:")
        if (
            not normalized.startswith("sha256:")
            or len(digest) != 64
            or any(char not in "0123456789abcdef" for char in digest)
        ):
            raise ContentOcrRevisionRequired()
        if normalized != resolved.document_revision:
            raise ContentOcrRevisionChanged(resolved.document_revision)

    def _cache_key(
        self,
        resolved: ResolvedContentOcrTarget,
        *,
        user_id: str,
    ) -> str:
        return self._cache_store.build_key(
            user_id=user_id,
            source_id=resolved.source_id,
            document_revision=resolved.document_revision,
            target_kind=resolved.target.kind,
            target_id=resolved.target.id,
            language_hint=resolved.language_hint,
        )

    async def _close_db_before_provider_work(self, db) -> None:
        close = getattr(db, "close", None)
        if not callable(close):
            return
        result = close()
        if inspect.isawaitable(result):
            await result

    def _get_ocr_provider(self):
        if self._ocr_provider is None:
            from app.services.content.ocr.provider_factory import (
                create_content_ocr_provider,
            )

            self._ocr_provider = create_content_ocr_provider()
        return self._ocr_provider
