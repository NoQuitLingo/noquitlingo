from __future__ import annotations

import asyncio
from app.language_core import normalize_tag
from contextlib import AsyncExitStack
import inspect
import logging
from dataclasses import dataclass
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import desc, select, update

from app.config import settings
from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionLocal
from app.services.core.observability import ApplicationError
from app.models.content.content_orm import ContentOcrJob
from app.models.content.content_schemas import (
    ContentOcrJobResponse,
    ContentOcrJobStatusResponse,
    SourceType,
)
from app.services.content.comic.comic_asset_service import (
    resolve_indexed_comic_filename,
    resolve_managed_comic_item_id,
)
from app.services.content.ocr.content_ocr_service import (
    ContentOcrBadRequest,
    ContentOcrNotFound,
    ContentOcrOverloaded,
    ContentOcrRevisionChanged,
    ContentOcrService,
)
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content.comic import managed_comic_read
from app.services.core.managed_files import ManagedFiles
from app.services.core.storage_work import drain_task
from app.services.core.source_id import parse_strict_source_id
from app.services.transcription.job_limiter import BoundedJobLimiter, JobReservation


logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ComicJobDocument:
    page_count: int
    document_revision: str | None
    language_hint: str | None = None


PageCountResolver = Callable[
    ..., int | ComicJobDocument | Awaitable[int | ComicJobDocument]
]
_UNLIMITED_TEST_QUEUE_SIZE = 1_000_000


content_ocr_job_limiter = BoundedJobLimiter(
    max_concurrent=settings.CONTENT_OCR_MAX_CONCURRENT_JOBS,
    max_queued=settings.CONTENT_OCR_MAX_QUEUED_JOBS,
)


class ContentOcrJobService:
    def __init__(
        self,
        *,
        schedule_background: bool = True,
        ocr_service: ContentOcrService | None = None,
        page_count_resolver: PageCountResolver | None = None,
        comic_provider_factory: Callable[[], object] = ComicProvider,
        job_limiter: BoundedJobLimiter | None = None,
        create_task_fn: Callable[[Any], Any] | None = None,
        managed_files: ManagedFiles | None = None,
        session_factory=None,
    ) -> None:
        self._files = managed_files
        self._session_factory = session_factory
        self._tasks: set[asyncio.Task] = set()
        self._closed = False
        self._shutdown = None
        self._schedule_background = schedule_background
        self._ocr_service = ocr_service or ContentOcrService(
            comic_provider_factory=comic_provider_factory, managed_files=managed_files
        )
        self._page_count_resolver = page_count_resolver
        self._comic_provider_factory = comic_provider_factory
        if job_limiter is not None:
            self._job_limiter = job_limiter
        elif schedule_background:
            self._job_limiter = content_ocr_job_limiter
        else:
            self._job_limiter = BoundedJobLimiter(
                max_concurrent=_UNLIMITED_TEST_QUEUE_SIZE,
                max_queued=_UNLIMITED_TEST_QUEUE_SIZE,
            )
        self._create_task_fn = create_task_fn or asyncio.create_task
        self._job_reservations: dict[int, JobReservation] = {}
        self._item_start_locks: dict[tuple[str, str], asyncio.Lock] = {}
        self._item_start_locks_guard = asyncio.Lock()

    async def start_item_job(
        self,
        db,
        *,
        user_id: str,
        source_id: str,
        force: bool = False,
    ) -> ContentOcrJobResponse:
        if self._closed:
            raise ContentOcrOverloaded("Content OCR is shutting down")
        canonical_source_id = self._validate_comic_source_id(source_id)
        await self._require_comic_access(db, canonical_source_id, user_id=user_id)
        await self._close_db_before_work(db)
        start_lock = await self._get_item_start_lock(user_id, canonical_source_id)
        from app.services.core.deployment_runtime import resource_lock

        async with (
            start_lock,
            resource_lock("ocr-start", f"{user_id}:{canonical_source_id}"),
        ):
            return await self._start_item_job_locked(
                db,
                user_id=user_id,
                source_id=canonical_source_id,
                force=force,
            )

    async def _start_item_job_locked(
        self,
        db,
        *,
        user_id: str,
        source_id: str,
        force: bool = False,
    ) -> ContentOcrJobResponse:
        existing = await self._find_latest_job(
            db,
            user_id=user_id,
            source_id=source_id,
            statuses=("queued", "processing"),
        )
        if existing is not None:
            return self._to_response(existing)

        reservation = self._job_limiter.try_reserve()
        if reservation is None:
            raise ContentOcrOverloaded("Content OCR capacity is full. Try again later.")

        job = ContentOcrJob(
            user_id=user_id,
            source_type=SourceType.COMIC.value,
            source_id=source_id,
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
        try:
            db.add(job)
            await db.commit()
            await db.refresh(job)
        except BaseException as exc:
            try:
                if isinstance(exc, asyncio.CancelledError):
                    job.status = "cancelled"
                else:
                    job.status = "failed"
                    job.last_error = str(exc)
                job.completed_at = utc_now()
                await db.commit()
            except Exception:
                pass
            finally:
                await reservation.release()
            raise

        # Track even tasks canceled before their coroutine's first instruction;
        # their finally blocks cannot release admission, but App shutdown can.
        self._job_reservations[job.id] = reservation
        if self._schedule_background:
            job_coro = self._run_job(job.id, reservation=reservation)
            try:
                if self._closed:
                    raise ContentOcrOverloaded("Content OCR is shutting down")
                task = self._create_task_fn(job_coro)
                if isinstance(task, asyncio.Task):
                    self._tasks.add(task)
                    task.add_done_callback(self._task_done)
            except BaseException as exc:
                close = getattr(job_coro, "close", None)
                if callable(close):
                    close()
                try:
                    job.status = "failed"
                    job.last_error = str(exc)
                    job.completed_at = utc_now()
                    await db.commit()
                finally:
                    self._job_reservations.pop(job.id, None)
                    await reservation.release()
                raise

        return self._to_response(job)

    def _task_done(self, task):
        self._tasks.discard(task)
        if not task.cancelled():
            task.exception()

    async def _stop(self):
        tasks = tuple(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for job_id, reservation in tuple(self._job_reservations.items()):
            await self._mark_job_terminal_with_fresh_session(job_id, status="cancelled")
            await reservation.release()
        self._job_reservations.clear()

    async def aclose(self):
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise

    async def _get_item_start_lock(self, user_id: str, source_id: str) -> asyncio.Lock:
        key = (user_id, source_id)
        async with self._item_start_locks_guard:
            lock = self._item_start_locks.get(key)
            if lock is None:
                lock = asyncio.Lock()
                self._item_start_locks[key] = lock
            return lock

    async def get_latest_item_job(
        self,
        db,
        *,
        user_id: str,
        source_id: str,
    ) -> ContentOcrJobStatusResponse:
        canonical_source_id = self._validate_comic_source_id(source_id)
        await self._require_comic_access(db, canonical_source_id, user_id=user_id)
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
        reservation: JobReservation | None = None,
    ) -> ContentOcrJobResponse:
        reservation = reservation or self._job_reservations.pop(job_id, None)
        usage_owner = AsyncExitStack()
        try:
            try:
                result = await db.execute(
                    select(ContentOcrJob).where(ContentOcrJob.id == job_id)
                )
            except asyncio.CancelledError:
                await self._mark_job_terminal_with_fresh_session(
                    job_id,
                    status="cancelled",
                )
                raise
            except Exception as exc:
                await self._mark_job_terminal_with_fresh_session(
                    job_id,
                    status="failed",
                    last_error=str(exc),
                )
                raise
            job = result.scalar_one_or_none()
            if job is None:
                raise ContentOcrNotFound("OCR job not found")
            from app.services.usage.media import media_job_scope

            await usage_owner.enter_async_context(
                media_job_scope(job.user_id, f"ocr:{job.id}")
            )

            try:
                await self._close_db_before_work(db)
                if reservation is not None:
                    await reservation.wait_for_start()

                document = await self._resolve_job_document(
                    db, job.source_id, user_id=job.user_id
                )
                # Resolving the immutable manifest releases the read connection.
                job = await db.merge(job)
                total_targets = document.page_count
                job.document_revision = document.document_revision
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
                            **(
                                {"expected_language_hint": document.language_hint}
                                if document.language_hint
                                else {}
                            ),
                            **(
                                {
                                    "expected_document_revision": document.document_revision
                                }
                                if document.document_revision is not None
                                else {}
                            ),
                        )
                        if (
                            document.document_revision
                            and response.result
                            and response.result.document_revision
                            != document.document_revision
                        ):
                            raise ContentOcrRevisionChanged(
                                response.result.document_revision or "",
                                source_type="comic",
                            )
                        # OCR deliberately releases the connection before provider work.
                        # Reattach the job before recording the page outcome.
                        job = await db.merge(job)
                        if response.status == "ready":
                            job.ready_targets += 1
                        elif response.status == "no_text":
                            job.no_text_targets += 1
                        else:
                            job.failed_targets += 1
                    except (
                        ContentOcrRevisionChanged,
                        ContentOcrNotFound,
                        ApplicationError,
                    ):
                        job = await db.merge(job)
                        job.failed_targets += 1
                        raise
                    except Exception as exc:  # noqa: BLE001 - page-level failures are counted.
                        job = await db.merge(job)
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
            except asyncio.CancelledError:
                job = await db.merge(job)
                job.status = "cancelled"
                job.completed_at = utc_now()
                await db.commit()
                await db.refresh(job)
                raise
            except Exception as exc:
                job = await db.merge(job)
                job.status = "failed"
                job.last_error = (
                    exc.code
                    if isinstance(exc, ApplicationError)
                    and exc.code.startswith("usage.")
                    else str(exc)
                )
                job.completed_at = utc_now()
                await db.commit()
                await db.refresh(job)
                return self._to_response(job)
        finally:
            try:
                await usage_owner.aclose()
            finally:
                if reservation is not None:
                    await reservation.release()

    async def _mark_job_terminal_with_fresh_session(
        self,
        job_id: int,
        *,
        status: str,
        last_error: str | None = None,
    ) -> None:
        values: dict[str, Any] = {
            "status": status,
            "completed_at": utc_now(),
        }
        if last_error is not None:
            values["last_error"] = last_error
        try:
            async with (self._session_factory or AsyncSessionLocal)() as db:
                await db.execute(
                    update(ContentOcrJob)
                    .where(
                        ContentOcrJob.id == job_id,
                        ContentOcrJob.status.in_(("queued", "processing")),
                    )
                    .values(**values)
                )
                await db.commit()
        except Exception as exc:
            logger.warning(
                "Failed to mark OCR job %s as %s after pre-load failure: %s",
                job_id,
                status,
                exc,
            )

    async def _run_job(
        self,
        job_id: int,
        *,
        reservation: JobReservation | None = None,
    ) -> None:
        try:
            async with (self._session_factory or AsyncSessionLocal)() as db:
                await self.process_job_with_session(db, job_id, reservation=reservation)
        except asyncio.CancelledError:
            await self._mark_job_terminal_with_fresh_session(job_id, status="cancelled")
            raise
        except Exception:
            await self._mark_job_terminal_with_fresh_session(job_id, status="failed")
            raise
        finally:
            owned = self._job_reservations.pop(job_id, None)
            if owned is not None:
                await owned.release()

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

    async def _close_db_before_work(self, db) -> None:
        close = getattr(db, "close", None)
        if callable(close):
            result = close()
            if inspect.isawaitable(result):
                await result

    async def _require_comic_access(self, db, source_id: str, *, user_id: str) -> str:
        parsed = parse_strict_source_id(source_id)
        if parsed is None:
            raise ContentOcrBadRequest("Invalid source_id format")
        filename = await resolve_indexed_comic_filename(
            db, item_id=parsed.item_id, user_id=user_id
        )
        if not filename:
            raise ContentOcrNotFound("Comic not found or not accessible")
        return filename

    async def _resolve_job_document(
        self, db, source_id: str, *, user_id: str
    ) -> ComicJobDocument:
        filename = await self._require_comic_access(db, source_id, user_id=user_id)
        if self._page_count_resolver is not None:
            value = self._page_count_resolver(db=db, source_id=source_id)
            if inspect.isawaitable(value):
                value = await value
            # Explicit injected resolvers keep scheduler-only tests independent
            # from files; the production resolver below always has an identity.
            return (
                value
                if isinstance(value, ComicJobDocument)
                else ComicJobDocument(int(value), None)
            )

        parsed = parse_strict_source_id(source_id)
        if parsed is None:
            raise ContentOcrBadRequest("Invalid source_id format")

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
            await self._close_db_before_work(db)
            async with AsyncExitStack() as stack:
                manifest = await managed_comic_read.comic_manifest(
                    self._files, read, stack
                )
                return ComicJobDocument(
                    manifest.metadata.page_count,
                    manifest.metadata.revision,
                    normalize_tag(
                        getattr(
                            getattr(manifest.metadata, "comic_metadata", None),
                            "language",
                            None,
                        )
                    ),
                )
        await self._close_db_before_work(db)
        provider = self._comic_provider_factory()
        manifest = await run_in_threadpool(
            provider.get_manifest, filename, item_id=parsed.item_id
        )
        if manifest is None or manifest.page_count <= 0:
            raise ContentOcrBadRequest("Comic page count is unavailable")
        return ComicJobDocument(
            manifest.page_count,
            manifest.fingerprint.document_revision,
            normalize_tag(
                getattr(getattr(manifest, "metadata", None), "language", None)
            ),
        )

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
            document_revision=job.document_revision,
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
