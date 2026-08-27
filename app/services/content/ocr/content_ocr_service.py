from __future__ import annotations

from dataclasses import dataclass
import inspect
from typing import Callable, Literal

from fastapi.concurrency import run_in_threadpool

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
)
from app.services.content.index import content_index_query_service
from app.services.content.ocr.cache_store import InMemoryContentOcrCacheStore
from app.services.content.ocr.result_store import ContentOcrResultStore
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.pdf.provider import PdfProvider
from app.services.core.source_id import parse_strict_source_id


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

    @property
    def asset_path(self) -> str:
        return f"pages/{self.page_index}"


class ContentOcrService:
    def __init__(
        self,
        *,
        comic_provider_factory: Callable[[], object] = ComicProvider,
        pdf_provider_factory: Callable[[], object] = PdfProvider,
        ocr_provider=None,
        cache_store: InMemoryContentOcrCacheStore | None = None,
        result_store: ContentOcrResultStore | None = None,
    ) -> None:
        self._comic_provider_factory = comic_provider_factory
        self._pdf_provider_factory = pdf_provider_factory
        self._ocr_provider = ocr_provider
        self._cache_store = cache_store or InMemoryContentOcrCacheStore()
        self._result_store = result_store or ContentOcrResultStore()

    async def get_status(
        self,
        *,
        source_id: str,
        target: ContentOcrTarget,
        user_id: str,
        db,
    ) -> ContentOcrResponse:
        resolved = await self._resolve_target(source_id, target, db, user_id=user_id)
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
    ) -> ContentOcrResponse:
        if trigger != "manual_current_target":
            raise ContentOcrBadRequest(
                "Only current-target OCR scans are available in v1"
            )
        resolved = await self._resolve_target(source_id, target, db, user_id=user_id)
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
        source_id: str,
        page_index: int,
        user_id: str,
        db,
        force: bool = False,
    ) -> ContentOcrResponse:
        target = ContentOcrTarget(kind="page", id=str(page_index), index=page_index)
        resolved = await self._resolve_comic_target(source_id, target, db)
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
            if stored is not None:
                await self._cache_store.set(cache_key, stored)
                return ContentOcrResponse(
                    status=stored.status,
                    source_id=resolved.source_id,
                    target=resolved.target,
                    result=stored,
                )
            cached = await self._cache_store.get(cache_key)
            if cached is not None:
                return ContentOcrResponse(
                    status=cached.status,
                    source_id=resolved.source_id,
                    target=resolved.target,
                    result=cached,
                )
        else:
            await self._close_db_before_provider_work(db)

        try:
            if resolved.source_type == SourceType.COMIC.value:
                provider = self._comic_provider_factory()
                image_bytes, media_type = await run_in_threadpool(
                    provider.get_image,
                    resolved.filename,
                    resolved.asset_path,
                    item_id=resolved.provider_item_id,
                )
            elif resolved.source_type == SourceType.PDF.value:
                provider = self._pdf_provider_factory()
                image_bytes, media_type = await run_in_threadpool(
                    provider.get_page_image,
                    resolved.filename,
                    resolved.asset_path,
                    item_id=resolved.provider_item_id,
                    expected_source_size_bytes=resolved.source_size_bytes,
                    expected_source_mtime_ns=resolved.source_mtime_ns,
                )
            else:
                raise ContentOcrBadRequest("Unsupported OCR source type")
        except (ComicArchiveError, FileNotFoundError, IndexError, ValueError) as exc:
            raise ContentOcrBadRequest(str(exc)) from exc

        ocr_provider = self._get_ocr_provider()
        provider_result = await ocr_provider.scan_image(
            image_bytes,
            media_type,
            language_hint=None,
            mode="ocr",
        )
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
            normalization_signature="content-ocr-normalizer:v1",
            generated_at=utc_now(),
            trigger_policy=trigger_policy,
            source_context={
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
            return await self._resolve_comic_target(source_id, target, db)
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

        provider = self._comic_provider_factory()
        resolved_filename = await resolve_indexed_comic_filename(
            db,
            item_id=parsed.item_id,
            provider=provider,
        )
        if resolved_filename is None:
            if hasattr(db, "execute"):
                raise ContentOcrNotFound("Comic not found or not accessible")
            resolved_filename = await run_in_threadpool(
                provider.resolve_item_reference,
                parsed.item_id,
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
        return ResolvedContentOcrTarget(
            source_type=SourceType.COMIC.value,
            source_id=f"comic:{parsed.item_id}:0",
            item_id=parsed.item_id,
            filename=resolved_filename,
            provider_item_id=provider_item_id,
            page_index=page_index,
            target=normalized_target,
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
            document_revision=(
                resource.document_revision if resource is not None else None
            ),
            source_size_bytes=(
                resource.source_size_bytes if resource is not None else None
            ),
            source_mtime_ns=(
                resource.source_mtime_ns if resource is not None else None
            ),
        )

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
