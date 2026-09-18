from __future__ import annotations

import asyncio
import base64
import binascii
import logging
import time
from collections import defaultdict, deque
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, settings
from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionFactory, open_async_session
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
)
from app.models.content.content_upload_schemas import (
    ContentUploadError,
    ContentUploadListResponse,
    ContentUploadRemovalResponse,
    ContentUploadResponse,
)
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.index.content_index_service import refresh_content_index
from app.services.content.reading.book_conversion_service import (
    is_ebook_converter_available,
)
from app.services.content.reading.local_book_library import CONVERTIBLE_FORMATS
from app.services.content.subscription.source_subscription_service import (
    BUILTIN_READING_SOURCE_ID,
)
from app.services.content.upload.store import (
    ContentUploadEmptyError,
    ContentUploadInsufficientStorageError,
    ContentUploadStore,
    ContentUploadStoreError,
    ContentUploadTooLargeError,
    PublishedUpload,
    StagedUpload,
    get_default_content_upload_store,
)
from app.services.content.upload.validation import (
    UploadValidationResult,
    build_metadata_opf,
    detect_upload_format,
    sanitize_original_filename,
    upload_media_type,
    validate_upload_file,
)
from app.services.core.cache_invalidation import invalidate_content
from app.services.core.observability import log_event
from app.services.core.process_isolation import (
    FreshProcessLimitError,
    FreshProcessWorkerError,
    run_in_fresh_process,
)

logger = logging.getLogger(__name__)

_VALIDATION_TIMEOUT_SECONDS = 120.0
_VALIDATION_MAX_RSS_BYTES = 768 * 1024 * 1024
_PUBLIC_STATUS = {
    "publishing": "validating",
    "removing": "removed",
}
_ACTIVE_ASSET_STATUSES = {"queued", "validating", "publishing", "indexing"}


def _byte_size_bucket(size_bytes: int) -> str:
    size = max(0, int(size_bytes))
    if size < 1024 * 1024:
        return "lt_1_mib"
    if size < 16 * 1024 * 1024:
        return "1_to_16_mib"
    if size < 64 * 1024 * 1024:
        return "16_to_64_mib"
    if size < 256 * 1024 * 1024:
        return "64_to_256_mib"
    return "gte_256_mib"


def _duration_ms(started_at: float) -> int:
    return max(0, round((time.monotonic() - started_at) * 1000))


async def _invalidate_content_users(user_ids: list[str]) -> None:
    for user_id in dict.fromkeys(user_ids):
        try:
            await invalidate_content(user_id)
        except Exception as exc:
            log_event(
                logger,
                "content.upload.cache_invalidation_failed",
                level=logging.WARNING,
                fields={"exception_class": type(exc).__name__},
            )


class ContentUploadModuleError(RuntimeError):
    def __init__(
        self,
        *,
        code: str,
        status_code: int,
        safe_message: str,
        retryable: bool = False,
        retry_after: int | None = None,
    ) -> None:
        self.code = code
        self.status_code = status_code
        self.safe_message = safe_message
        self.retryable = retryable
        self.retry_after = retry_after
        super().__init__(code)


class _ContentUploadBusy(ContentUploadModuleError):
    def __init__(self) -> None:
        super().__init__(
            code="content_upload.busy",
            status_code=429,
            safe_message="Another content upload is already in progress. Try again shortly.",
            retryable=True,
            retry_after=5,
        )


class _ContentUploadRateLimited(ContentUploadModuleError):
    def __init__(self) -> None:
        super().__init__(
            code="content_upload.rate_limited",
            status_code=429,
            safe_message="Too many content uploads were started. Try again later.",
            retryable=True,
            retry_after=60,
        )


class ContentUploadAdmission:
    """Finite process-local transfer admission for the supported single App."""

    def __init__(
        self,
        *,
        max_active_per_user: int,
        max_active_global: int,
        starts_per_hour: int,
        clock: Callable[[], datetime] = utc_now,
    ) -> None:
        self.max_active_per_user = max(1, int(max_active_per_user))
        self.max_active_global = max(1, int(max_active_global))
        self.starts_per_hour = max(1, int(starts_per_hour))
        self._clock = clock
        self._lock = asyncio.Lock()
        self._active_global = 0
        self._active_by_user: dict[str, int] = defaultdict(int)
        self._starts_by_user: dict[str, deque[datetime]] = defaultdict(deque)

    @asynccontextmanager
    async def reserve(self, user_id: str):
        normalized_user_id = str(user_id)
        async with self._lock:
            now = self._clock()
            cutoff = now - timedelta(hours=1)
            starts = self._starts_by_user[normalized_user_id]
            while starts and starts[0] <= cutoff:
                starts.popleft()
            if len(starts) >= self.starts_per_hour:
                log_event(
                    logger,
                    "content.upload.admission_rejected",
                    fields={"error_code": "content_upload.rate_limited"},
                )
                raise _ContentUploadRateLimited()
            if (
                self._active_global >= self.max_active_global
                or self._active_by_user[normalized_user_id] >= self.max_active_per_user
            ):
                log_event(
                    logger,
                    "content.upload.admission_rejected",
                    fields={"error_code": "content_upload.busy"},
                )
                raise _ContentUploadBusy()
            starts.append(now)
            self._active_global += 1
            self._active_by_user[normalized_user_id] += 1
        try:
            yield
        finally:
            async with self._lock:
                self._active_global = max(0, self._active_global - 1)
                remaining = max(0, self._active_by_user[normalized_user_id] - 1)
                if remaining:
                    self._active_by_user[normalized_user_id] = remaining
                else:
                    self._active_by_user.pop(normalized_user_id, None)


class ContentUploadTaskRegistry:
    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def schedule(self, asset_id: str, worker: Callable[[], Awaitable[None]]) -> bool:
        current = self._tasks.get(asset_id)
        if current is not None and not current.done():
            return False
        task = asyncio.create_task(worker())
        self._tasks[asset_id] = task
        task.add_done_callback(
            lambda completed, key=asset_id: self._complete(key, completed)
        )
        return True

    def _complete(self, asset_id: str, task: asyncio.Task[None]) -> None:
        if self._tasks.get(asset_id) is task:
            self._tasks.pop(asset_id, None)
        if task.cancelled():
            return
        try:
            task.result()
        except Exception as exc:
            log_event(
                logger,
                "content.upload.background_task_failed",
                level=logging.ERROR,
                fields={"exception_class": type(exc).__name__},
            )

    async def cancel(self, asset_id: str) -> bool:
        task = self._tasks.get(asset_id)
        if task is None or task.done():
            return False
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        if self._tasks.get(asset_id) is task:
            self._tasks.pop(asset_id, None)
        return True

    async def cancel_all(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()

    def is_active(self, asset_id: str) -> bool:
        task = self._tasks.get(asset_id)
        return bool(task is not None and not task.done())


@dataclass(frozen=True, slots=True)
class _ClaimOutcome:
    asset_id: str
    claim_id: str
    asset_status: str
    reused: bool
    should_process: bool
    retry_existing: bool = False


@dataclass(frozen=True, slots=True)
class _UploadProjection:
    claim: ContentUploadClaim
    asset: ContentUploadAsset
    item_id: str | None


ValidationRunner = Callable[[Path, str], Awaitable[UploadValidationResult]]
IndexRunner = Callable[[], Awaitable[dict[str, Any]]]


def _validate_in_worker(path: str, original_filename: str) -> UploadValidationResult:
    return validate_upload_file(path, original_filename=original_filename)


async def _default_validation_runner(
    path: Path, original_filename: str
) -> UploadValidationResult:
    return await run_in_fresh_process(
        _validate_in_worker,
        str(path),
        original_filename,
        timeout_seconds=_VALIDATION_TIMEOUT_SECONDS,
        max_rss_bytes=_VALIDATION_MAX_RSS_BYTES,
    )


async def _default_index_runner() -> dict[str, Any]:
    return await refresh_content_index(
        scope="reading", wait=True, reason="content_upload"
    )


async def _run_blocking_to_completion(function, /, *args, **kwargs):
    """Do not release ownership while a cancelled worker thread still mutates files."""

    task = asyncio.create_task(asyncio.to_thread(function, *args, **kwargs))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await asyncio.gather(task, return_exceptions=True)
        raise


class ContentUploadModule:
    """Deep module owning content upload state, bytes, processing, and projection."""

    def __init__(
        self,
        *,
        session_factory: AsyncSessionFactory,
        store: ContentUploadStore,
        config: Settings = settings,
        admission: ContentUploadAdmission | None = None,
        task_registry: ContentUploadTaskRegistry | None = None,
        validation_runner: ValidationRunner | None = None,
        index_runner: IndexRunner | None = None,
        schedule_background: bool = True,
    ) -> None:
        self._session_factory = session_factory
        self._store = store
        self._config = config
        self._admission = admission or ContentUploadAdmission(
            max_active_per_user=config.CONTENT_UPLOAD_MAX_ACTIVE_PER_USER,
            max_active_global=config.CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL,
            starts_per_hour=config.CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR,
        )
        self._tasks = task_registry or ContentUploadTaskRegistry()
        self._validation_runner = validation_runner or _default_validation_runner
        self._index_runner = index_runner or _default_index_runner
        self._schedule_background = schedule_background

    async def _receive_to_staging(self, source: Any, *, token: str) -> StagedUpload:
        task = asyncio.create_task(
            asyncio.to_thread(
                self._store.receive,
                source,
                token=token,
                max_bytes=self._config.CONTENT_UPLOAD_MAX_BYTES,
                min_free_bytes=self._config.CONTENT_UPLOAD_MIN_FREE_BYTES,
            )
        )
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            [result] = await asyncio.gather(task, return_exceptions=True)
            if isinstance(result, StagedUpload):
                await _run_blocking_to_completion(
                    self._store.delete_staged, result.path
                )
            raise

    async def accept(self, *, user_id: str, upload: Any) -> ContentUploadResponse:
        if not self._config.CONTENT_UPLOADS_ENABLED:
            raise ContentUploadModuleError(
                code="content_upload.disabled",
                status_code=503,
                safe_message="Content uploads are not enabled on this server.",
            )

        original_filename = sanitize_original_filename(
            getattr(upload, "filename", None)
        )
        format_name = detect_upload_format(original_filename)
        if format_name is None:
            raise ContentUploadModuleError(
                code="content_upload.unsupported_format",
                status_code=415,
                safe_message="Choose a supported learning-content file.",
            )
        if format_name in CONVERTIBLE_FORMATS and not is_ebook_converter_available(
            self._config.EBOOK_CONVERT_BINARY
        ):
            raise ContentUploadModuleError(
                code="content_upload.converter_unavailable",
                status_code=503,
                safe_message=(
                    "This file type cannot be processed by this server right now."
                ),
                retryable=True,
            )
        source = getattr(upload, "file", None)
        if source is None or not hasattr(source, "read"):
            raise ContentUploadModuleError(
                code="content_upload.empty",
                status_code=422,
                safe_message="The selected content file could not be read.",
            )

        candidate_asset_id = str(uuid4())
        staged_path: Path | None = None
        async with self._admission.reserve(str(user_id)):
            try:
                staged = await self._receive_to_staging(
                    source,
                    token=candidate_asset_id,
                )
                staged_path = staged.path
                outcome = await self._claim_received(
                    user_id=str(user_id),
                    candidate_asset_id=candidate_asset_id,
                    sha256=staged.sha256,
                    size_bytes=staged.size_bytes,
                    format_name=format_name,
                    original_filename=original_filename,
                )
            except ContentUploadTooLargeError as exc:
                raise ContentUploadModuleError(
                    code="content_upload.too_large",
                    status_code=413,
                    safe_message="The content file is too large.",
                ) from exc
            except ContentUploadEmptyError as exc:
                raise ContentUploadModuleError(
                    code="content_upload.empty",
                    status_code=422,
                    safe_message="The content file is empty.",
                ) from exc
            except ContentUploadInsufficientStorageError as exc:
                raise ContentUploadModuleError(
                    code="content_upload.insufficient_storage",
                    status_code=507,
                    safe_message="The server does not have enough free space for this upload.",
                    retryable=True,
                ) from exc
            except ContentUploadStoreError as exc:
                raise ContentUploadModuleError(
                    code="content_upload.storage_failed",
                    status_code=503,
                    safe_message="The content file could not be stored. Try again.",
                    retryable=True,
                ) from exc
            except BaseException:
                if staged_path is not None:
                    await _run_blocking_to_completion(
                        self._store.delete_staged, staged_path
                    )
                raise

        if outcome.asset_status in {"removing", "removed"}:
            if staged_path is not None:
                await _run_blocking_to_completion(
                    self._store.delete_staged, staged_path
                )
            raise ContentUploadModuleError(
                code="content_upload.removed_by_admin",
                status_code=409,
                safe_message="This content was removed by the server administrator.",
            )

        if outcome.retry_existing and staged_path is not None:
            try:
                staged_path = await _run_blocking_to_completion(
                    self._store.adopt_staged,
                    staged_path,
                    asset_id=outcome.asset_id,
                )
                await self._reset_failed_asset(outcome.asset_id)
            except BaseException:
                cleanup_paths = {staged_path, self._store.staged_path(outcome.asset_id)}
                for cleanup_path in cleanup_paths:
                    if cleanup_path.exists():
                        await _run_blocking_to_completion(
                            self._store.delete_staged, cleanup_path
                        )
                raise
        elif outcome.reused and staged_path is not None:
            await _run_blocking_to_completion(self._store.delete_staged, staged_path)

        log_event(
            logger,
            "content.upload.accepted",
            fields={
                "format": format_name,
                "byte_size_bucket": _byte_size_bucket(staged.size_bytes),
                "reused": outcome.reused,
                "status": _PUBLIC_STATUS.get(
                    outcome.asset_status, outcome.asset_status
                ),
            },
        )

        if outcome.should_process or outcome.retry_existing:
            self._schedule(outcome.asset_id)
        elif outcome.asset_status in _ACTIVE_ASSET_STATUSES:
            expected_staged = self._store.staged_path(outcome.asset_id)
            if expected_staged.is_file():
                self._schedule(outcome.asset_id)

        return await self.get(
            user_id=str(user_id),
            upload_id=outcome.claim_id,
            reused=outcome.reused,
        )

    async def get(
        self,
        *,
        user_id: str,
        upload_id: str,
        reused: bool = False,
        allow_any_claim: bool = False,
    ) -> ContentUploadResponse:
        async with open_async_session(self._session_factory) as db:
            projection = await self._load_projection(
                db,
                upload_id=upload_id,
                user_id=str(user_id),
                allow_any_claim=allow_any_claim,
            )
        if projection is None:
            raise ContentUploadModuleError(
                code="content_upload.not_found",
                status_code=404,
                safe_message="Content upload not found.",
            )
        return self._to_response(projection, reused=reused)

    async def list_for_user(
        self,
        *,
        user_id: str,
        limit: int = 20,
        cursor: str | None = None,
    ) -> ContentUploadListResponse:
        bounded_limit = min(max(int(limit), 1), 100)
        cursor_value = self._decode_cursor(cursor) if cursor else None
        async with open_async_session(self._session_factory) as db:
            stmt = (
                select(ContentUploadClaim, ContentUploadAsset, SourceItem.item_id)
                .join(
                    ContentUploadAsset,
                    ContentUploadAsset.id == ContentUploadClaim.asset_id,
                )
                .outerjoin(
                    SourceItem, SourceItem.id == ContentUploadAsset.source_item_id
                )
                .where(ContentUploadClaim.user_id == str(user_id))
                .order_by(
                    ContentUploadClaim.created_at.desc(),
                    ContentUploadClaim.id.desc(),
                )
                .limit(bounded_limit + 1)
            )
            if cursor_value is not None:
                created_at, claim_id = cursor_value
                stmt = stmt.where(
                    or_(
                        ContentUploadClaim.created_at < created_at,
                        and_(
                            ContentUploadClaim.created_at == created_at,
                            ContentUploadClaim.id < claim_id,
                        ),
                    )
                )
            rows = list((await db.execute(stmt)).all())

        has_more = len(rows) > bounded_limit
        rows = rows[:bounded_limit]
        projections = [
            _UploadProjection(claim=row[0], asset=row[1], item_id=row[2])
            for row in rows
        ]
        next_cursor = None
        if has_more and projections:
            last = projections[-1].claim
            next_cursor = self._encode_cursor(last.created_at, last.id)
        return ContentUploadListResponse(
            items=[self._to_response(item) for item in projections],
            next_cursor=next_cursor,
        )

    async def resume_pending(self) -> int:
        recoverable_statuses = (*_ACTIVE_ASSET_STATUSES, "removing")
        async with open_async_session(self._session_factory) as db:
            rows = list(
                (
                    await db.execute(
                        select(
                            ContentUploadAsset.id,
                            ContentUploadAsset.sha256,
                            ContentUploadAsset.format,
                            ContentUploadAsset.size_bytes,
                            ContentUploadAsset.status,
                        )
                        .where(ContentUploadAsset.status.in_(recoverable_statuses))
                        .order_by(
                            ContentUploadAsset.created_at,
                            ContentUploadAsset.id,
                        )
                    )
                ).all()
            )
        owned_asset_ids = {str(row.id) for row in rows}
        await _run_blocking_to_completion(
            self._store.cleanup_stale_parts,
            stale_after_seconds=self._config.CONTENT_UPLOAD_STALE_PART_SECONDS,
            owned_asset_ids=owned_asset_ids,
        )

        scheduled = 0
        for row in rows:
            try:
                scheduled += int(await self._resume_pending_asset(row))
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log_event(
                    logger,
                    "content.upload.recovery_asset_failed",
                    level=logging.WARNING,
                    fields={
                        "status": str(row.status),
                        "exception_class": type(exc).__name__,
                    },
                )
                try:
                    staged = self._store.staged_path(str(row.id))
                    if staged.exists():
                        await _run_blocking_to_completion(
                            self._store.delete_staged, staged
                        )
                    await self._discard_expected_publication(
                        str(row.id),
                        sha256=str(row.sha256),
                        format_name=str(row.format),
                    )
                except Exception as cleanup_exc:
                    log_event(
                        logger,
                        "content.upload.recovery_cleanup_failed",
                        level=logging.WARNING,
                        fields={
                            "exception_class": type(cleanup_exc).__name__,
                        },
                    )
                if row.status != "removing":
                    try:
                        await self._mark_failed(
                            str(row.id),
                            "content_upload.storage_failed",
                            retryable=True,
                        )
                    except Exception as persist_exc:
                        log_event(
                            logger,
                            "content.upload.recovery_state_failed",
                            level=logging.WARNING,
                            fields={
                                "exception_class": type(persist_exc).__name__,
                            },
                        )
        log_event(
            logger,
            "content.upload.recovery_completed",
            fields={
                "candidate_count": len(rows),
                "scheduled_count": scheduled,
            },
        )
        return scheduled

    async def _resume_pending_asset(self, row: Any) -> bool:
        asset_id = str(row.id)
        if self._tasks.is_active(asset_id):
            return False
        if row.status == "removing":
            return self._schedule_removal(asset_id)

        published = self._store.find_published(
            sha256=str(row.sha256),
            format_name=str(row.format),
        )
        if published is not None:
            if not await self._file_matches_asset(
                published.file_path,
                sha256=str(row.sha256),
                size_bytes=int(row.size_bytes),
            ):
                await self._discard_expected_publication(
                    asset_id,
                    sha256=str(row.sha256),
                    format_name=str(row.format),
                )
                await self._mark_failed(
                    asset_id,
                    "content_upload.storage_failed",
                    retryable=False,
                )
                return False
            if not await self._prepare_recovered_publication(asset_id, published):
                return False
            if await self._complete_if_indexed(asset_id):
                return False
            return self._schedule_indexing(
                asset_id,
                published,
                format_name=str(row.format),
            )

        staged_path = self._store.staged_path(asset_id)
        if row.status != "indexing" and staged_path.is_file():
            if await self._file_matches_asset(
                staged_path,
                sha256=str(row.sha256),
                size_bytes=int(row.size_bytes),
            ):
                return self._schedule(asset_id)
            await _run_blocking_to_completion(self._store.delete_staged, staged_path)

        await self._discard_expected_publication(
            asset_id,
            sha256=str(row.sha256),
            format_name=str(row.format),
        )
        await self._mark_failed(
            asset_id,
            "content_upload.storage_failed",
            retryable=True,
        )
        return False

    async def shutdown(self) -> None:
        await self._tasks.cancel_all()

    async def remove_asset(self, *, asset_id: str) -> ContentUploadRemovalResponse:
        retained_claims = await self._begin_removal(str(asset_id))
        await self._tasks.cancel(str(asset_id))
        started_at = time.monotonic()
        try:
            await self._finish_removal(str(asset_id))
        except ContentUploadModuleError as exc:
            log_event(
                logger,
                "content.upload.removal_failed",
                level=logging.WARNING,
                fields={
                    "error_code": exc.code,
                    "exception_class": type(exc).__name__,
                    "duration_ms": _duration_ms(started_at),
                },
            )
            raise
        except Exception as exc:
            log_event(
                logger,
                "content.upload.removal_failed",
                level=logging.WARNING,
                fields={
                    "error_code": "content_upload.storage_failed",
                    "exception_class": type(exc).__name__,
                    "duration_ms": _duration_ms(started_at),
                },
            )
            raise ContentUploadModuleError(
                code="content_upload.storage_failed",
                status_code=503,
                safe_message="The managed content could not be removed. Try again.",
                retryable=True,
            ) from exc
        log_event(
            logger,
            "content.upload.removed",
            fields={
                "status": "removed",
                "retained_claims": retained_claims,
                "duration_ms": _duration_ms(started_at),
            },
        )
        return ContentUploadRemovalResponse(
            asset_id=str(asset_id),
            status="removed",
            retained_claims=retained_claims,
        )

    def _schedule(self, asset_id: str) -> bool:
        if not self._schedule_background:
            return False
        return self._tasks.schedule(
            asset_id,
            lambda: self._process_asset(asset_id),
        )

    def _schedule_indexing(
        self,
        asset_id: str,
        published: PublishedUpload,
        *,
        format_name: str,
    ) -> bool:
        if not self._schedule_background:
            return False
        return self._tasks.schedule(
            asset_id,
            lambda: self._resume_indexing(
                asset_id,
                published,
                format_name=format_name,
            ),
        )

    def _schedule_removal(self, asset_id: str) -> bool:
        if not self._schedule_background:
            return False
        return self._tasks.schedule(
            asset_id,
            lambda: self._finish_removal(asset_id),
        )

    async def _claim_received(
        self,
        *,
        user_id: str,
        candidate_asset_id: str,
        sha256: str,
        size_bytes: int,
        format_name: str,
        original_filename: str,
    ) -> _ClaimOutcome:
        for _attempt in range(3):
            async with open_async_session(self._session_factory) as db:
                try:
                    asset = await db.scalar(
                        select(ContentUploadAsset).where(
                            ContentUploadAsset.sha256 == sha256
                        )
                    )
                    created_asset = asset is None
                    if asset is None:
                        asset = ContentUploadAsset(
                            id=candidate_asset_id,
                            sha256=sha256,
                            format=format_name,
                            media_type=upload_media_type(format_name),
                            size_bytes=size_bytes,
                            status="queued",
                        )
                        db.add(asset)
                        await db.flush()
                    elif asset.format != format_name:
                        await db.rollback()
                        raise ContentUploadModuleError(
                            code="content_upload.format_mismatch",
                            status_code=415,
                            safe_message="The file contents do not match its file type.",
                        )

                    if asset.status in {"removing", "removed"}:
                        removed_asset_id = asset.id
                        removed_status = asset.status
                        await db.rollback()
                        return _ClaimOutcome(
                            asset_id=removed_asset_id,
                            claim_id="",
                            asset_status=removed_status,
                            reused=True,
                            should_process=False,
                        )

                    claim = await db.scalar(
                        select(ContentUploadClaim)
                        .where(ContentUploadClaim.user_id == user_id)
                        .where(ContentUploadClaim.asset_id == asset.id)
                    )
                    if claim is None:
                        claim = ContentUploadClaim(
                            asset_id=asset.id,
                            user_id=user_id,
                            original_filename=original_filename,
                        )
                        db.add(claim)
                        await db.flush()
                    retry_existing = not created_asset and asset.status == "failed"
                    await db.commit()
                    return _ClaimOutcome(
                        asset_id=asset.id,
                        claim_id=claim.id,
                        asset_status=asset.status,
                        reused=not created_asset,
                        should_process=created_asset,
                        retry_existing=retry_existing,
                    )
                except IntegrityError:
                    await db.rollback()
                    continue
        raise ContentUploadModuleError(
            code="content_upload.storage_failed",
            status_code=503,
            safe_message="The content upload could not be recorded. Try again.",
            retryable=True,
        )

    async def _reset_failed_asset(self, asset_id: str) -> None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"removing", "removed"}:
                return
            asset.status = "queued"
            asset.error_code = None
            asset.error_retryable = False
            asset.storage_rel_path = None
            asset.processing_started_at = None
            asset.updated_at = utc_now()
            await db.commit()

    async def _process_asset(self, asset_id: str) -> None:
        staged_path = self._store.staged_path(asset_id)
        phase = "validation"
        published: PublishedUpload | None = None
        try:
            original_filename = await self._begin_validation(asset_id)
            if original_filename is None:
                return
            validation_started_at = time.monotonic()
            result = await self._validation_runner(staged_path, original_filename)
            validation_format = detect_upload_format(original_filename) or "unknown"
            log_event(
                logger,
                "content.upload.validation_completed",
                fields={
                    "format": validation_format,
                    "outcome": "succeeded" if result.ok else "failed",
                    "error_code": result.error_code,
                    "retryable": result.retryable,
                    "duration_ms": _duration_ms(validation_started_at),
                },
            )
            if not result.ok or result.document is None:
                await _run_blocking_to_completion(
                    self._store.delete_staged, staged_path
                )
                await self._mark_failed(
                    asset_id,
                    result.error_code or "content_upload.storage_failed",
                    retryable=result.retryable,
                )
                return

            phase = "publication"
            if not await self._set_asset_status(asset_id, "publishing"):
                await _run_blocking_to_completion(
                    self._store.delete_staged, staged_path
                )
                return
            asset_identity = await self._load_asset_identity(asset_id)
            if asset_identity is None:
                return
            sha256, _format_name = asset_identity
            await _run_blocking_to_completion(
                self._store.ensure_capacity,
                required_bytes=0,
                min_free_bytes=self._config.CONTENT_UPLOAD_MIN_FREE_BYTES,
            )
            metadata_opf = build_metadata_opf(
                title=result.document.title,
                sha256=sha256,
            )
            published = await _run_blocking_to_completion(
                self._store.publish,
                staged_path,
                asset_id=asset_id,
                sha256=sha256,
                format_name=result.document.format,
                metadata_opf=metadata_opf,
            )
            if not await self._begin_indexing(
                asset_id,
                published=published,
                title=result.document.title,
                media_type=result.document.media_type,
                format_name=result.document.format,
            ):
                return

            phase = "indexing"
            await self._resume_indexing(
                asset_id,
                published,
                format_name=result.document.format,
            )
        except asyncio.CancelledError:
            raise
        except ContentUploadInsufficientStorageError as exc:
            log_event(
                logger,
                "content.upload.processing_failed",
                level=logging.WARNING,
                fields={
                    "phase": phase,
                    "error_code": "content_upload.insufficient_storage",
                    "exception_class": type(exc).__name__,
                },
            )
            await self._discard_failed_publication(asset_id, published)
            await self._mark_failed(
                asset_id,
                "content_upload.insufficient_storage",
                retryable=True,
            )
        except (FreshProcessLimitError, FreshProcessWorkerError) as exc:
            log_event(
                logger,
                "content.upload.validation_completed",
                level=logging.WARNING,
                fields={
                    "outcome": "failed",
                    "error_code": "content_upload.storage_failed",
                    "retryable": True,
                    "exception_class": type(exc).__name__,
                },
            )
            await self._discard_failed_publication(asset_id, published)
            await self._mark_failed(
                asset_id, "content_upload.storage_failed", retryable=True
            )
        except Exception as exc:
            log_event(
                logger,
                "content.upload.processing_failed",
                level=logging.WARNING,
                fields={
                    "phase": phase,
                    "exception_class": type(exc).__name__,
                },
            )
            await self._discard_failed_publication(asset_id, published)
            if phase == "publication" and published is None:
                asset_identity = await self._load_asset_identity(asset_id)
                if asset_identity is not None:
                    await self._discard_expected_publication(
                        asset_id,
                        sha256=asset_identity[0],
                        format_name=asset_identity[1],
                    )
            code = (
                "content_upload.index_failed"
                if phase == "indexing"
                else "content_upload.storage_failed"
            )
            await self._mark_failed(asset_id, code, retryable=True)

    async def _resume_indexing(
        self,
        asset_id: str,
        published: PublishedUpload,
        *,
        format_name: str,
    ) -> None:
        started_at = time.monotonic()
        try:
            if await self._complete_if_indexed(asset_id):
                log_event(
                    logger,
                    "content.upload.index_completed",
                    fields={
                        "format": format_name,
                        "outcome": "succeeded",
                        "reconciled": True,
                        "duration_ms": _duration_ms(started_at),
                    },
                )
                return
            await self._index_runner()
            if not await self._complete_if_indexed(asset_id):
                raise RuntimeError("managed upload did not produce a ready source item")
            log_event(
                logger,
                "content.upload.index_completed",
                fields={
                    "format": format_name,
                    "outcome": "succeeded",
                    "reconciled": False,
                    "duration_ms": _duration_ms(started_at),
                },
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log_event(
                logger,
                "content.upload.index_completed",
                level=logging.WARNING,
                fields={
                    "format": format_name,
                    "outcome": "failed",
                    "error_code": "content_upload.index_failed",
                    "retryable": True,
                    "exception_class": type(exc).__name__,
                    "duration_ms": _duration_ms(started_at),
                },
            )
            await self._discard_failed_publication(asset_id, published)
            await self._mark_failed(
                asset_id,
                "content_upload.index_failed",
                retryable=True,
            )

    async def _begin_validation(self, asset_id: str) -> str | None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"ready", "removing", "removed"}:
                return None
            claim = await db.scalar(
                select(ContentUploadClaim)
                .where(ContentUploadClaim.asset_id == asset_id)
                .order_by(ContentUploadClaim.created_at, ContentUploadClaim.id)
                .limit(1)
            )
            if claim is None:
                asset.status = "failed"
                asset.error_code = "content_upload.storage_failed"
                asset.error_retryable = False
                await db.commit()
                return None
            asset.status = "validating"
            asset.processing_started_at = utc_now()
            asset.error_code = None
            asset.error_retryable = False
            asset.updated_at = utc_now()
            await db.commit()
            return claim.original_filename

    async def _set_asset_status(self, asset_id: str, status: str) -> bool:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"removing", "removed"}:
                return False
            asset.status = status
            asset.updated_at = utc_now()
            await db.commit()
            return True

    async def _load_asset_identity(self, asset_id: str) -> tuple[str, str] | None:
        async with open_async_session(self._session_factory) as db:
            row = (
                await db.execute(
                    select(ContentUploadAsset.sha256, ContentUploadAsset.format)
                    .where(ContentUploadAsset.id == asset_id)
                    .where(ContentUploadAsset.status.not_in(("removing", "removed")))
                )
            ).one_or_none()
        return (str(row[0]), str(row[1])) if row is not None else None

    async def _begin_indexing(
        self,
        asset_id: str,
        *,
        published: PublishedUpload,
        title: str,
        media_type: str,
        format_name: str,
    ) -> bool:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"removing", "removed"}:
                return False
            asset.status = "indexing"
            asset.storage_rel_path = published.storage_rel_path
            asset.public_title = title
            asset.media_type = media_type
            asset.format = format_name
            asset.updated_at = utc_now()
            item = await self._find_managed_source_item(db, asset)
            if item is not None:
                item.status = "processing"
                item.updated_at = utc_now()
                asset.source_item_id = item.id
            await db.commit()
            return True

    async def _prepare_recovered_publication(
        self,
        asset_id: str,
        published: PublishedUpload,
    ) -> bool:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"removing", "removed"}:
                return False
            asset.status = "indexing"
            asset.storage_rel_path = published.storage_rel_path
            asset.processing_started_at = utc_now()
            asset.updated_at = utc_now()
            item = await self._find_managed_source_item(db, asset)
            if item is not None:
                item.status = "processing"
                item.updated_at = utc_now()
                asset.source_item_id = item.id
            await db.commit()
            return True

    async def _find_managed_source_item(
        self,
        db: AsyncSession,
        asset: ContentUploadAsset,
    ) -> SourceItem | None:
        source = await db.scalar(
            select(ContentSource).where(
                ContentSource.source_id == BUILTIN_READING_SOURCE_ID
            )
        )
        if source is None:
            return None
        candidates = list(
            (
                await db.scalars(
                    select(SourceItem)
                    .where(SourceItem.source_db_id == source.id)
                    .where(SourceItem.checksum == f"sha256:{asset.sha256}")
                )
            ).all()
        )
        expected_suffix = (
            f"managed-uploads/{asset.sha256[:2]}/{asset.sha256}/content.{asset.format}"
        )
        for candidate in candidates:
            detail = (
                candidate.detail_json if isinstance(candidate.detail_json, dict) else {}
            )
            relative_path = str(detail.get("library_rel_path") or "").replace("\\", "/")
            if relative_path.endswith(expected_suffix):
                return candidate
        return None

    async def _complete_if_indexed(self, asset_id: str) -> bool:
        invalidation_user_ids: list[str] = []
        transition_to_ready = False
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"removing", "removed"}:
                return False
            item = await self._find_managed_source_item(db, asset)
            if item is None:
                return False
            detail = item.detail_json if isinstance(item.detail_json, dict) else {}
            if detail.get("index_status") != "indexed":
                return False
            active_units = int(
                await db.scalar(
                    select(SourceItemUnit.id)
                    .where(SourceItemUnit.source_item_id == item.id)
                    .where(SourceItemUnit.status == "active")
                    .limit(1)
                )
                is not None
            )
            if not active_units:
                return False
            if (
                asset.format in {"epub", *CONVERTIBLE_FORMATS}
                and not item.active_epub_artifact_key
            ):
                return False
            if (
                asset.format == "pdf"
                and str(detail.get("indexed_pdf_revision") or "").lower()
                != f"sha256:{asset.sha256}"
            ):
                return False

            transition_to_ready = asset.status != "ready"
            if transition_to_ready:
                invalidation_user_ids = [
                    str(user_id)
                    for user_id in (
                        await db.scalars(
                            select(ContentUploadClaim.user_id).where(
                                ContentUploadClaim.asset_id == asset_id
                            )
                        )
                    ).all()
                ]
            item.status = "active"
            item.updated_at = utc_now()
            asset.source_item_id = item.id
            asset.public_title = asset.public_title or item.title
            asset.updated_at = utc_now()
            await db.commit()

        if not transition_to_ready:
            return True

        # Retire the claimant's pre-activation source summary before `ready`
        # becomes observable to polling clients and triggers their shelf refresh.
        await _invalidate_content_users(invalidation_user_ids)

        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"removing", "removed"}:
                return False
            asset.status = "ready"
            asset.error_code = None
            asset.error_retryable = False
            asset.processing_started_at = None
            asset.updated_at = utc_now()
            await db.commit()
        return True

    async def _file_matches_asset(
        self,
        path: Path,
        *,
        sha256: str,
        size_bytes: int,
    ) -> bool:
        try:
            if path.stat().st_size != int(size_bytes):
                return False
            actual_sha256 = await _run_blocking_to_completion(
                self._store.file_sha256, path
            )
        except (OSError, ContentUploadStoreError):
            return False
        return actual_sha256 == str(sha256).lower()

    async def _discard_expected_publication(
        self,
        asset_id: str,
        *,
        sha256: str,
        format_name: str,
    ) -> None:
        try:
            storage_rel_path = self._store.expected_storage_rel_path(
                sha256=sha256,
                format_name=format_name,
            )
            removed = await _run_blocking_to_completion(
                self._store.quarantine_removed,
                storage_rel_path,
                asset_id=asset_id,
            )
            if removed is None:
                candidate = self._store.quarantined_path(asset_id)
                removed = candidate if candidate.exists() else None
            await _run_blocking_to_completion(self._store.delete_removed, removed)
        except ContentUploadStoreError as exc:
            log_event(
                logger,
                "content.upload.cleanup_failed",
                level=logging.WARNING,
                fields={
                    "cleanup_scope": "expected_publication",
                    "exception_class": type(exc).__name__,
                },
            )

    async def _discard_failed_publication(
        self, asset_id: str, published: PublishedUpload | None
    ) -> None:
        if published is None:
            staged = self._store.staged_path(asset_id)
            if staged.exists():
                await _run_blocking_to_completion(self._store.delete_staged, staged)
            return
        try:
            removed = await _run_blocking_to_completion(
                self._store.quarantine_removed,
                published.storage_rel_path,
                asset_id=asset_id,
            )
            await _run_blocking_to_completion(self._store.delete_removed, removed)
        except ContentUploadStoreError as exc:
            log_event(
                logger,
                "content.upload.cleanup_failed",
                level=logging.WARNING,
                fields={
                    "cleanup_scope": "failed_publication",
                    "exception_class": type(exc).__name__,
                },
            )

    async def _begin_removal(self, asset_id: str) -> int:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None:
                raise ContentUploadModuleError(
                    code="content_upload.not_found",
                    status_code=404,
                    safe_message="Content upload not found.",
                )
            retained_claims = int(
                await db.scalar(
                    select(func.count(ContentUploadClaim.id)).where(
                        ContentUploadClaim.asset_id == asset_id
                    )
                )
                or 0
            )
            if asset.status == "removed":
                return retained_claims
            item = (
                await db.get(SourceItem, asset.source_item_id)
                if asset.source_item_id is not None
                else await self._find_managed_source_item(db, asset)
            )
            if item is not None:
                item.status = "inactive"
                item.updated_at = utc_now()
                asset.source_item_id = item.id
            asset.status = "removing"
            asset.error_code = None
            asset.error_retryable = False
            asset.updated_at = utc_now()
            await db.commit()
            return retained_claims

    async def _finish_removal(self, asset_id: str) -> None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None:
                raise ContentUploadModuleError(
                    code="content_upload.not_found",
                    status_code=404,
                    safe_message="Content upload not found.",
                )
            if asset.status == "removed":
                return
            sha256 = asset.sha256
            format_name = asset.format
            storage_rel_path = asset.storage_rel_path or (
                self._store.expected_storage_rel_path(
                    sha256=sha256,
                    format_name=format_name,
                )
            )

        staged = self._store.staged_path(asset_id)
        if staged.exists():
            await _run_blocking_to_completion(self._store.delete_staged, staged)
        removed = await _run_blocking_to_completion(
            self._store.quarantine_removed,
            storage_rel_path,
            asset_id=asset_id,
        )
        if removed is None:
            candidate = self._store.quarantined_path(asset_id)
            removed = candidate if candidate.exists() else None

        try:
            await self._index_runner()
        except Exception as exc:
            raise ContentUploadModuleError(
                code="content_upload.index_failed",
                status_code=503,
                safe_message="The content index could not finish removing this item.",
                retryable=True,
            ) from exc

        await _run_blocking_to_completion(self._store.delete_removed, removed)
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None:
                return
            item = (
                await db.get(SourceItem, asset.source_item_id)
                if asset.source_item_id is not None
                else await self._find_managed_source_item(db, asset)
            )
            if item is not None:
                item.status = "inactive"
                item.updated_at = utc_now()
                asset.source_item_id = item.id
            asset.status = "removed"
            asset.storage_rel_path = None
            asset.error_code = "content_upload.removed_by_admin"
            asset.error_retryable = False
            asset.processing_started_at = None
            asset.updated_at = utc_now()
            await db.commit()

    async def _mark_failed(
        self, asset_id: str, error_code: str, *, retryable: bool
    ) -> None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None or asset.status in {"removing", "removed"}:
                return
            item = (
                await db.get(SourceItem, asset.source_item_id)
                if asset.source_item_id is not None
                else await self._find_managed_source_item(db, asset)
            )
            if item is not None:
                item.status = "failed"
                item.updated_at = utc_now()
                asset.source_item_id = item.id
            asset.status = "failed"
            asset.storage_rel_path = None
            asset.error_code = error_code
            asset.error_retryable = bool(retryable)
            asset.processing_started_at = None
            asset.updated_at = utc_now()
            await db.commit()

    async def _load_projection(
        self,
        db: AsyncSession,
        *,
        upload_id: str,
        user_id: str,
        allow_any_claim: bool,
    ) -> _UploadProjection | None:
        stmt = (
            select(ContentUploadClaim, ContentUploadAsset, SourceItem.item_id)
            .join(
                ContentUploadAsset,
                ContentUploadAsset.id == ContentUploadClaim.asset_id,
            )
            .outerjoin(SourceItem, SourceItem.id == ContentUploadAsset.source_item_id)
            .where(ContentUploadClaim.id == str(upload_id))
        )
        if not allow_any_claim:
            stmt = stmt.where(ContentUploadClaim.user_id == user_id)
        row = (await db.execute(stmt)).one_or_none()
        if row is None:
            return None
        return _UploadProjection(claim=row[0], asset=row[1], item_id=row[2])

    def _to_response(
        self, projection: _UploadProjection, *, reused: bool = False
    ) -> ContentUploadResponse:
        asset = projection.asset
        public_status = _PUBLIC_STATUS.get(asset.status, asset.status)
        error = (
            ContentUploadError(
                code=asset.error_code,
                retryable=asset.error_retryable,
            )
            if asset.error_code
            else None
        )
        return ContentUploadResponse(
            upload_id=projection.claim.id,
            asset_id=asset.id,
            status=public_status,
            reused=reused,
            format=asset.format,
            size_bytes=asset.size_bytes,
            title=asset.public_title,
            item_id=projection.item_id if public_status == "ready" else None,
            source_item_id=(asset.source_item_id if public_status == "ready" else None),
            original_filename=projection.claim.original_filename,
            error=error,
            created_at=projection.claim.created_at,
            updated_at=asset.updated_at,
        )

    @staticmethod
    def _encode_cursor(created_at: datetime, claim_id: str) -> str:
        aware = created_at
        if aware.tzinfo is None or aware.utcoffset() is None:
            aware = aware.replace(tzinfo=UTC)
        payload = f"{aware.astimezone(UTC).isoformat()}|{claim_id}".encode("utf-8")
        return base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")

    @staticmethod
    def _decode_cursor(cursor: str) -> tuple[datetime, str]:
        try:
            raw = str(cursor).strip()
            padding = "=" * (-len(raw) % 4)
            decoded = base64.urlsafe_b64decode(f"{raw}{padding}").decode("utf-8")
            timestamp, claim_id = decoded.rsplit("|", 1)
            created_at = datetime.fromisoformat(timestamp)
            if created_at.tzinfo is None or created_at.utcoffset() is None:
                raise ValueError
            if not claim_id:
                raise ValueError
            return created_at.astimezone(UTC), claim_id
        except (binascii.Error, ValueError, UnicodeDecodeError) as exc:
            raise ContentUploadModuleError(
                code="content_upload.invalid_cursor",
                status_code=422,
                safe_message="The upload history cursor is invalid.",
            ) from exc


content_upload_store = get_default_content_upload_store()
content_upload_admission = ContentUploadAdmission(
    max_active_per_user=settings.CONTENT_UPLOAD_MAX_ACTIVE_PER_USER,
    max_active_global=settings.CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL,
    starts_per_hour=settings.CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR,
)
content_upload_task_registry = ContentUploadTaskRegistry()


def build_content_upload_module(
    session_factory: AsyncSessionFactory,
) -> ContentUploadModule:
    return ContentUploadModule(
        session_factory=session_factory,
        store=content_upload_store,
        admission=content_upload_admission,
        task_registry=content_upload_task_registry,
    )
