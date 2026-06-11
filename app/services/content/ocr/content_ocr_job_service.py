from __future__ import annotations

import asyncio
import inspect
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import desc, select

from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionLocal
from app.models.content.content_orm import ContentOcrJob
from app.models.content.content_schemas import (
    ContentOcrJobResponse,
    ContentOcrJobStatusResponse,
    SourceType,
)
from app.services.content.comic.comic_asset_service import resolve_indexed_comic_filename
from app.services.content.ocr.content_ocr_service import (
    ContentOcrBadRequest,
    ContentOcrNotFound,
    ContentOcrService,
)
from app.services.content_providers.comic.provider import ComicProvider
from app.services.core.source_id import parse_strict_source_id


PageCountResolver = Callable[..., int | Awaitable[int]]


class ContentOcrJobService:
    def __init__(
        self,
        *,
        schedule_background: bool = True,
        ocr_service: ContentOcrService | None = None,
        page_count_resolver: PageCountResolver | None = None,
        comic_provider_factory: Callable[[], object] = ComicProvider,
    ) -> None:
        self._schedule_background = schedule_background
        self._ocr_service = ocr_service or ContentOcrService(
            comic_provider_factory=comic_provider_factory
        )
        self._page_count_resolver = page_count_resolver
        self._comic_provider_factory = comic_provider_factory

    async def start_item_job(
        self,
        db,
        *,
        user_id: str,
        source_id: str,
        force: bool = False,
    ) -> ContentOcrJobResponse:
        canonical_source_id = self._validate_comic_source_id(source_id)
        if not force:
            existing = await self._find_latest_job(
                db,
                user_id=user_id,
                source_id=canonical_source_id,
                statuses=("queued", "processing"),
            )
            if existing is not None:
                return self._to_response(existing)

        job = ContentOcrJob(
            user_id=user_id,
            source_type=SourceType.COMIC.value,
            source_id=canonical_source_id,
            target_scope="item",
            trigger="manual_item_batch",
            status="queued",
            total_targets=0,
            processed_targets=0,
            ready_targets=0,
            no_text_targets=0,
            failed_targets=0,
            force_rescan=force,
        )
        db.add(job)
        await db.commit()
        await db.refresh(job)

        if self._schedule_background:
            asyncio.create_task(self._run_job(job.id))

        return self._to_response(job)

    async def get_latest_item_job(
        self,
        db,
        *,
        user_id: str,
        source_id: str,
    ) -> ContentOcrJobStatusResponse:
        canonical_source_id = self._validate_comic_source_id(source_id)
        job = await self._find_latest_job(
            db,
            user_id=user_id,
            source_id=canonical_source_id,
        )
        return ContentOcrJobStatusResponse(
            job=self._to_response(job) if job is not None else None
        )

    async def process_job_with_session(
        self,
        db,
        job_id: int,
    ) -> ContentOcrJobResponse:
        result = await db.execute(select(ContentOcrJob).where(ContentOcrJob.id == job_id))
        job = result.scalar_one_or_none()
        if job is None:
            raise ContentOcrNotFound("OCR job not found")

        try:
            total_targets = await self._resolve_page_count(db, job.source_id)
            job.status = "processing"
            job.started_at = job.started_at or utc_now()
            job.total_targets = total_targets
            await db.commit()

            for page_index in range(total_targets):
                try:
                    response = await self._ocr_service.scan_page_for_job(
                        source_id=job.source_id,
                        page_index=page_index,
                        user_id=job.user_id,
                        db=db,
                        force=job.force_rescan,
                    )
                    if response.status == "ready":
                        job.ready_targets += 1
                    elif response.status == "no_text":
                        job.no_text_targets += 1
                    else:
                        job.failed_targets += 1
                except Exception as exc:  # noqa: BLE001 - page-level failures are counted.
                    job.failed_targets += 1
                    job.last_error = str(exc)
                finally:
                    job.processed_targets += 1
                    await db.commit()

            if (
                job.processed_targets > 0
                and job.failed_targets >= job.processed_targets
                and job.ready_targets == 0
                and job.no_text_targets == 0
            ):
                job.status = "failed"
            else:
                job.status = "completed"
            job.completed_at = utc_now()
            await db.commit()
            await db.refresh(job)
            return self._to_response(job)
        except Exception as exc:
            job.status = "failed"
            job.last_error = str(exc)
            job.completed_at = utc_now()
            await db.commit()
            await db.refresh(job)
            return self._to_response(job)

    async def _run_job(self, job_id: int) -> None:
        async with AsyncSessionLocal() as db:
            await self.process_job_with_session(db, job_id)

    async def _find_latest_job(
        self,
        db,
        *,
        user_id: str,
        source_id: str,
        statuses: tuple[str, ...] | None = None,
    ) -> ContentOcrJob | None:
        stmt = (
            select(ContentOcrJob)
            .where(
                ContentOcrJob.user_id == user_id,
                ContentOcrJob.source_id == source_id,
                ContentOcrJob.target_scope == "item",
            )
            .order_by(desc(ContentOcrJob.created_at), desc(ContentOcrJob.id))
        )
        if statuses is not None:
            stmt = stmt.where(ContentOcrJob.status.in_(statuses))
        result = await db.execute(stmt)
        return result.scalars().first()

    async def _resolve_page_count(self, db, source_id: str) -> int:
        if self._page_count_resolver is not None:
            value = self._page_count_resolver(db=db, source_id=source_id)
            if inspect.isawaitable(value):
                return int(await value)
            return int(value)

        parsed = parse_strict_source_id(source_id)
        if parsed is None:
            raise ContentOcrBadRequest("Invalid source_id format")

        provider = self._comic_provider_factory()
        filename = await resolve_indexed_comic_filename(
            db,
            item_id=parsed.item_id,
            provider=provider,
        )
        if filename is None:
            filename = await run_in_threadpool(provider.resolve_item_reference, parsed.item_id)
        if not filename:
            raise ContentOcrNotFound("Comic not found or not accessible")

        units = await run_in_threadpool(provider.get_units, filename)
        try:
            page_count = int(units["units"][0]["progress_total"])
        except (KeyError, IndexError, TypeError, ValueError) as exc:
            raise ContentOcrBadRequest("Comic page count is unavailable") from exc
        if page_count < 0:
            raise ContentOcrBadRequest("Comic page count is invalid")
        return page_count

    def _validate_comic_source_id(self, source_id: str) -> str:
        parsed = parse_strict_source_id(source_id)
        if parsed is None:
            raise ContentOcrBadRequest("Invalid source_id format")
        if parsed.source_type != SourceType.COMIC.value:
            raise ContentOcrBadRequest("Content OCR jobs support comic sources only")
        if parsed.unit_index != 0:
            raise ContentOcrBadRequest("Comic OCR jobs require unit index 0")
        return f"comic:{parsed.item_id}:0"

    def _to_response(self, job: ContentOcrJob) -> ContentOcrJobResponse:
        return ContentOcrJobResponse(
            job_id=job.id,
            source_id=job.source_id,
            source_type=SourceType.COMIC.value,
            scope=job.target_scope,
            trigger=job.trigger,
            status=job.status,
            total_targets=job.total_targets or 0,
            processed_targets=job.processed_targets or 0,
            ready_targets=job.ready_targets or 0,
            no_text_targets=job.no_text_targets or 0,
            failed_targets=job.failed_targets or 0,
            force_rescan=bool(job.force_rescan),
            last_error=job.last_error,
            started_at=job.started_at,
            completed_at=job.completed_at,
            created_at=job.created_at,
            updated_at=job.updated_at,
        )
