from __future__ import annotations

from app.services.core.deployment_runtime import (
    current as current_deployment,
    resource_lock,
    serialized,
)

import asyncio
import base64
import binascii
import json
import logging
import time
from collections import defaultdict, deque
from collections.abc import Awaitable, Callable
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from functools import partial
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4
from weakref import WeakValueDictionary

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import Settings, settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import AsyncSessionFactory, open_async_session
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import insert_for_session, with_for_update_if_supported
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
)
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
)
from app.services.content.reading.epub_import_publication import publish_epub_candidate
from app.services.content.reading.epub_parse_report_files import (
    capture_failed_parse_report,
    prepared_parse_report,
)
from app.services.content.reading.pdf_import import (
    publish_pdf_candidate,
    activate_managed_pdf_index,
)
from app.services.content.reading.reading_content_indexer import (
    activate_managed_epub_index,
)
from app.services.content.upload.reading_preparation import (
    READING_PREPARATION_BYTES,
    prepare_reading_generation,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FileIdentity, StorageError, fingerprint
from app.services.content.core.library_entries import (
    include_verified_item,
    lock_imported_item,
)
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
    ContentUploadSession,
    ContentUploadSessionFile,
)
from app.models.content.content_upload_schemas import (
    ContentUploadChunkResponse,
    ContentUploadError,
    ContentUploadListResponse,
    ContentUploadRemovalResponse,
    ContentUploadResponse,
    ContentUploadSessionCreate,
    ContentUploadSessionFileResponse,
    ContentUploadSessionListResponse,
    ContentUploadSessionResponse,
)
from app.models.orm import ContentSource, SourceItem, SourceItemUnit, LibraryEntry
from app.services.content.reading.book_conversion_service import (
    is_ebook_converter_available,
)
from app.services.content.reading.local_book_library import CONVERTIBLE_FORMATS
from app.services.content.audiobook.audiobook_content_indexer import (
    BUILTIN_AUDIOBOOK_SOURCE_ID,
    _audiobook_mode_capabilities,
)
from app.services.content.audiobook.audiobook_import import (
    activate_managed_audiobook_index,
    audiobook_import_build_fingerprint,
    build_audiobook_import_candidate,
    publish_audiobook_candidate,
)
from app.services.content.upload.audiobook_preparation import (
    AUDIOBOOK_PREPARATION_OVERHEAD,
    audiobook_preparation_size,
)
from app.services.content.upload.comic_preparation import (
    COMIC_UPLOAD_FORMATS,
    prepare_comic_generation,
)
from app.services.content.comic.comic_import import (
    activate_managed_comic_index,
    publish_comic_candidate,
)
from app.services.content.comic.comic_content_indexer import (
    BUILTIN_VISUAL_READING_SOURCE_ID,
)
from app.services.content_providers.comic.manifest_builder import (
    build_comic_capabilities,
)
from app.services.content.subscription.source_subscription_service import (
    BUILTIN_READING_SOURCE_ID,
)
from app.services.content.upload.adapters import (
    AudiobookUploadAdapter,
    ContentUploadDomainAdapter,
    ReadingUploadAdapter,
)
from app.services.content.upload.audiobook_validation import (
    AudiobookPackageFile,
    AudiobookPackageValidationResult,
    AudiobookPackageError,
    normalize_audiobook_relative_path,
    validate_audiobook_package,
)
from app.services.content.upload.errors import ContentUploadModuleError
from app.services.content.upload.quota import IntakeLimits, intake_limits, reserve_month
from app.services.policy.contract import Policies
from app.services.content.upload.store import (
    ContentUploadEmptyError,
    ContentUploadInsufficientStorageError,
    ContentUploadStore,
    ContentUploadStoreError,
    ContentUploadTooLargeError,
    PublishedUpload,
    StagedUpload,
    FilesystemContentUploadStore,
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
from app.services.core.storage_work import drain_task
from app.services.core.observability import log_event
from app.services.core.process_isolation import (
    FreshProcessLimitError,
    FreshProcessWorkerError,
    run_in_fresh_process,
)

logger = logging.getLogger(__name__)

_VALIDATION_TIMEOUT_SECONDS = 120.0
_VALIDATION_MAX_RSS_BYTES = 768 * 1024 * 1024
_AUDIOBOOK_VALIDATION_TIMEOUT_SECONDS = 10 * 60.0
_AUDIOBOOK_VALIDATION_MAX_RSS_BYTES = 1024 * 1024 * 1024
_CONTENT_UPLOAD_MAX_CHUNK_BYTES = 4 * 1024 * 1024
_MAX_SESSION_FILES = 2048
_AUDIOBOOK_MEDIA_TYPE = "application/vnd.noquitlingo.audiobook+json"
_PUBLIC_STATUS = {
    "publishing": "validating",
    "removing": "removed",
}
_ACTIVE_ASSET_STATUSES = {"queued", "validating", "publishing", "indexing"}
_ACTIVE_SESSION_STATUSES = {"receiving", "finalizing"}
_AUDIOBOOK_DIRECT_EXTENSIONS = {".mp3", ".m4a", ".m4b", ".wav"}


def _matches_processing(asset: ContentUploadAsset, processing_id: str | None) -> bool:
    return processing_id is None or (asset.processing_id or asset.id) == processing_id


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


def _read_managed_audiobook_manifest(path: Path) -> dict[str, Any]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or payload.get("kind") != "managed_audiobook":
        raise ValueError("invalid managed audiobook manifest")
    tracks = payload.get("tracks")
    if not isinstance(tracks, list) or not tracks:
        raise ValueError("invalid managed audiobook tracks")
    return payload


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


class _UploadIdentityChanged(Exception):
    """Retry only the short DB phase after a concurrent index attachment."""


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
        from app.services.core.deployment_runtime import try_capacity

        locks = []
        try:
            if current_deployment() is not None:
                for namespace, limit in (
                    ("upload-active", self.max_active_global),
                    (f"upload-active:{user_id}", self.max_active_per_user),
                ):
                    lock = try_capacity(namespace, limit)
                    if lock is None:
                        raise _ContentUploadBusy()
                    locks.append(lock)
            async with self._reserve_local(user_id):
                yield
        finally:
            for lock in reversed(locks):
                lock.close()

    @asynccontextmanager
    async def _reserve_local(self, user_id: str):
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
        self._next: dict[str, Callable[[], Awaitable[None]]] = {}
        self._shutdown: asyncio.Task | None = None

    def schedule(
        self,
        asset_id: str,
        worker: Callable[[], Awaitable[None]],
        *,
        after_current=False,
    ) -> bool:
        if self._shutdown is not None:
            return False
        current = self._tasks.get(asset_id)
        if current is not None and not current.done():
            if after_current:
                # One explicit newly received generation can wait for the old
                # owner to drain. This is not a retry of failed provider work.
                self._next[asset_id] = worker
            return False
        self._next.pop(asset_id, None)
        task = asyncio.create_task(worker())
        self._tasks[asset_id] = task
        task.add_done_callback(
            lambda completed, key=asset_id: self._complete(key, completed)
        )
        return True

    def _complete(self, asset_id: str, task: asyncio.Task[None]) -> None:
        pending = None
        if self._tasks.get(asset_id) is task:
            self._tasks.pop(asset_id, None)
            pending = self._next.pop(asset_id, None)
        if not task.cancelled():
            try:
                task.result()
            except Exception as exc:
                log_event(
                    logger,
                    "content.upload.background_task_failed",
                    level=logging.ERROR,
                    fields={"exception_class": type(exc).__name__},
                )
        if pending is not None:
            self.schedule(asset_id, pending)

    async def cancel(self, asset_id: str) -> bool:
        self._next.pop(asset_id, None)
        task = self._tasks.get(asset_id)
        if task is None or task.done():
            return False
        task.cancel()
        waiter = asyncio.gather(task, return_exceptions=True)
        try:
            await asyncio.shield(waiter)
        except asyncio.CancelledError:
            await drain_task(waiter)
            raise
        if self._tasks.get(asset_id) is task:
            self._tasks.pop(asset_id, None)
        return True

    async def _stop(self) -> None:
        self._next.clear()
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()

    async def cancel_all(self) -> None:
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise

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
    processing_id: str | None = None


@dataclass(frozen=True, slots=True)
class _UploadProjection:
    claim: ContentUploadClaim
    asset: ContentUploadAsset
    item_id: str | None


@dataclass(frozen=True, slots=True)
class _AudiobookClaimOutcome:
    asset_id: str
    claim_id: str
    asset_status: str
    reused: bool
    should_publish: bool
    processing_id: str | None = None


@dataclass(frozen=True)
class _ManagedSessionTarget:
    item_db_id: int
    book_id: str
    previous_index: str | None


@dataclass(frozen=True, slots=True)
class _SessionProjection:
    session: ContentUploadSession
    files: tuple[ContentUploadSessionFile, ...]
    upload: _UploadProjection | None


@dataclass(frozen=True)
class _ReadingTarget:
    item_db_id: int
    item_id: str
    epub_item_id: str
    filename: str
    format_name: str
    identity: FileIdentity
    previous_artifact: str | None
    previous_index: str | None


ValidationRunner = Callable[[Path, str], Awaitable[UploadValidationResult]]
AudiobookValidationRunner = Callable[
    [list[AudiobookPackageFile], str, str, Path, int],
    Awaitable[AudiobookPackageValidationResult],
]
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


def _validate_audiobook_in_worker(
    files: list[AudiobookPackageFile],
    input_kind: str,
    original_name: str,
    work_dir: str,
    max_bytes: int,
) -> AudiobookPackageValidationResult:
    return validate_audiobook_package(
        files,
        input_kind=input_kind,
        original_name=original_name,
        work_dir=work_dir,
        max_bytes=max_bytes,
    )


async def _default_audiobook_validation_runner(
    files: list[AudiobookPackageFile],
    input_kind: str,
    original_name: str,
    work_dir: Path,
    max_bytes: int,
    *,
    workspace=None,
) -> AudiobookPackageValidationResult:
    return await run_in_fresh_process(
        _validate_audiobook_in_worker,
        files,
        input_kind,
        original_name,
        str(work_dir),
        max_bytes,
        timeout_seconds=_AUDIOBOOK_VALIDATION_TIMEOUT_SECONDS,
        max_rss_bytes=_AUDIOBOOK_VALIDATION_MAX_RSS_BYTES,
        workspace=workspace,
    )


async def _default_index_runner() -> dict[str, Any]:
    # App intake activates one prepared managed candidate directly. The legacy
    # filesystem adapter remains an explicit test/migration seam, never an
    # implicit inventory importer when storage was not injected.
    raise StorageError("storage.unavailable")


async def _default_audiobook_index_runner() -> dict[str, Any]:
    raise StorageError("storage.unavailable")


async def _run_blocking_to_completion(function, /, *args, **kwargs):
    """Do not release ownership while a cancelled worker thread still mutates files."""

    task = asyncio.create_task(asyncio.to_thread(function, *args, **kwargs))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        try:
            await drain_task(task)
        except Exception:
            pass
        raise


class ContentUploadModule:
    """Deep module owning content upload state, bytes, processing, and projection."""

    def __init__(
        self,
        *,
        session_factory: AsyncSessionFactory,
        store: ContentUploadStore,
        config: Settings = settings,
        policies: Policies | None = None,
        admission: ContentUploadAdmission | None = None,
        task_registry: ContentUploadTaskRegistry | None = None,
        validation_runner: ValidationRunner | None = None,
        audiobook_validation_runner: AudiobookValidationRunner | None = None,
        index_runner: IndexRunner | None = None,
        audiobook_index_runner: IndexRunner | None = None,
        schedule_background: bool = True,
        managed_files: ManagedFiles | None = None,
    ) -> None:
        self._files = managed_files
        self._intake_reservations = {}
        self._session_reservations = {}
        self._session_factory = session_factory
        self._store = store
        self._config = config
        self._policies = policies
        self._admission = admission or ContentUploadAdmission(
            max_active_per_user=config.CONTENT_UPLOAD_MAX_ACTIVE_PER_USER,
            max_active_global=config.CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL,
            starts_per_hour=config.CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR,
        )
        self._tasks = task_registry or ContentUploadTaskRegistry()
        self._validation_runner = validation_runner or _default_validation_runner
        self._audiobook_validation_runner = (
            audiobook_validation_runner or _default_audiobook_validation_runner
        )
        self._index_runner = index_runner or _default_index_runner
        self._audiobook_index_runner = (
            audiobook_index_runner or _default_audiobook_index_runner
        )
        self._domain_adapters: dict[str, ContentUploadDomainAdapter] = {
            "reading": ReadingUploadAdapter(self._store, self._index_runner),
            "audiobook": AudiobookUploadAdapter(
                self._store, self._audiobook_index_runner
            ),
        }
        self._schedule_background = schedule_background
        # Each active/waiting request retains a strong local reference. Completed
        # sessions must not accumulate locks in the App-lived upload module.
        self._session_mutation_locks: WeakValueDictionary[str, asyncio.Lock] = (
            WeakValueDictionary()
        )
        # Legacy audiobook generations still share one publication path. The
        # single App must drain an old publisher/cleanup before its successor
        # touches that path, without holding SQL locks across filesystem work.
        self._audiobook_work_locks: WeakValueDictionary[str, asyncio.Lock] = (
            WeakValueDictionary()
        )

    @asynccontextmanager
    async def _write_session(self):
        # Acquire SQLite's writer before checkout starts a deferred transaction.
        async with self._session_factory() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            yield db

    async def _lock_asset(self, db: AsyncSession, asset_id: str):
        return await db.scalar(
            with_for_update_if_supported(
                select(ContentUploadAsset)
                .where(ContentUploadAsset.id == asset_id)
                .execution_options(populate_existing=True),
                db,
            )
        )

    async def _lock_identity_asset(self, db, *, kind, format_name, fingerprint):
        asset = await db.scalar(
            select(ContentUploadAsset).where(
                ContentUploadAsset.content_kind == kind,
                ContentUploadAsset.format == format_name,
                ContentUploadAsset.sha256 == fingerprint,
            )
        )
        if asset is None:
            return None, None
        item_id = asset.source_item_id
        item = await lock_imported_item(db, item_id) if item_id is not None else None
        asset = await self._lock_asset(db, asset.id)
        if asset is None or asset.source_item_id != item_id:
            # Never invert item -> asset lock order if the first snapshot was
            # taken before another worker attached the newly indexed item.
            raise _UploadIdentityChanged
        return asset, item

    async def _include_pending(self, db, asset, item, *, claim_id=None) -> list[str]:
        """Caller holds item then asset. Consume only current verified intake intent."""
        await db.flush()
        statement = (
            select(ContentUploadClaim)
            .where(
                ContentUploadClaim.asset_id == asset.id,
                ContentUploadClaim.inclusion_pending.is_(True),
            )
            .order_by(ContentUploadClaim.user_id)
        )
        if claim_id is not None:
            statement = statement.where(ContentUploadClaim.id == claim_id)
        users = []
        for claim in await db.scalars(with_for_update_if_supported(statement, db)):
            entry = (
                await db.execute(
                    select(LibraryEntry.status, LibraryEntry.removed_at).where(
                        LibraryEntry.source_item_id == item.id,
                        LibraryEntry.user_id == claim.user_id,
                    )
                )
            ).one_or_none()
            removed_at = entry.removed_at if entry is not None else None
            # The pending claim timestamp is its latest accepted intake instant.
            # Also fence work whose item linkage became known only after removal.
            if removed_at is None or ensure_utc_datetime(
                claim.updated_at
            ) > ensure_utc_datetime(removed_at):
                await include_verified_item(db, user_id=claim.user_id, item_id=item.id)
                if claim.quota_pending_month is not None and (
                    entry is None or entry.status == "removed"
                ):
                    # An already-active copy is not a new library addition.
                    claim.quota_used_month = max(
                        claim.quota_used_month or 0, claim.quota_pending_month
                    )
                users.append(claim.user_id)
            claim.quota_pending_month = None
            claim.inclusion_pending = False
        return users

    async def _managed_rebuild_needed(self, db, asset) -> bool:
        if (
            self._files is None
            or asset.status != "ready"
            or asset.content_kind != "reading"
        ):
            return False
        publication = await db.scalar(
            select(ContentPublication.id).where(
                ContentPublication.source_item_id == asset.source_item_id,
                ContentPublication.state == "active",
            )
        )
        if publication is None:
            return True
        return bool(
            await db.scalar(
                select(ContentPublicationResource.object_id)
                .join(
                    ManagedObject,
                    ManagedObject.id == ContentPublicationResource.object_id,
                )
                .where(
                    ContentPublicationResource.publication_id == publication,
                    ManagedObject.state.not_in(("ready", "retired")),
                )
                .limit(1)
            )
        )

    async def _include_ready_claim(self, db, asset, item, claim) -> None:
        if asset.status != "ready":
            return
        if item is None or item.status != "active":
            raise ContentUploadModuleError(
                code="content_upload.index_failed",
                status_code=503,
                safe_message="This content is not available right now.",
                retryable=True,
            )
        users = await self._include_pending(db, asset, item, claim_id=claim.id)
        if self._files is not None and users and asset.content_kind == "reading":
            publication_id = await db.scalar(
                select(ContentPublication.id).where(
                    ContentPublication.source_item_id == item.id,
                    ContentPublication.state == "active",
                )
            )
            if publication_id is not None:
                await activate_content_publication(
                    db, item_id=item.id, publication_id=publication_id, user_id=users[0]
                )

    async def _delete_intake(self, path: Path) -> None:
        await _run_blocking_to_completion(self._store.delete_staged, path)
        reservation = self._intake_reservations.pop(path, None)
        if reservation is not None:
            reservation.release()

    async def _reserve_intake(self, token: str, size: int, *, received=False):
        if self._files is None:
            return None
        path = self._store.staged_path(token)
        if path in self._intake_reservations:
            return self._intake_reservations[path]
        reservation = await self._reserve_capacity(
            size, written_bytes=size if received else 0
        )
        self._intake_reservations[path] = reservation
        return reservation

    async def _reserve_capacity(self, size: int, *, written_bytes: int = 0):
        files = self._files
        assert files is not None
        if files.workspaces is None:
            raise StorageError("storage.materialization_unconfigured")

        async def reserve():
            return await files.work.run(
                files.workspaces.budget.reserve,
                size,
                written_bytes=written_bytes,
                discard=lambda value: value.release(),
            )

        try:
            return await reserve()
        except StorageError as exc:
            if (
                exc.code != "storage.capacity_exhausted"
                or files.materializations is None
            ):
                raise
            await files.materializations.evict_idle()
            return await reserve()

    async def _reserve_session(self, session_id: str, total: int, received: int = 0):
        if self._files is None:
            return None
        reservation = self._session_reservations.get(session_id)
        if reservation is None:
            reservation = await self._reserve_capacity(total, written_bytes=received)
            self._session_reservations[session_id] = reservation
        else:
            reservation.account_written(received)
        return reservation

    async def _delete_session_intake(self, session_id: str) -> None:
        async def remove():
            await _run_blocking_to_completion(self._store.delete_session, session_id)
            reservation = self._session_reservations.pop(session_id, None)
            if reservation is not None:
                reservation.release()

        task = asyncio.create_task(remove())
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            await drain_task(task)
            raise

    async def _receive_to_staging(
        self, source: Any, *, token: str, max_bytes: int
    ) -> StagedUpload:
        reservation = await self._reserve_intake(token, max_bytes)
        task = asyncio.create_task(
            asyncio.to_thread(
                self._store.receive,
                source,
                token=token,
                max_bytes=max_bytes,
                min_free_bytes=self._config.CONTENT_UPLOAD_MIN_FREE_BYTES,
            )
        )
        try:
            result = await asyncio.shield(task)
            if reservation is not None:
                reservation.finish(result.size_bytes)
            return result
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                pass
            await drain_task(
                asyncio.create_task(self._delete_intake(self._store.staged_path(token)))
            )
            raise
        except BaseException:
            await self._delete_intake(self._store.staged_path(token))
            raise

    def reading_limits(self, user_id: str) -> IntakeLimits:
        return intake_limits(self._config, self._policies, str(user_id), "reading")

    async def accept(self, *, user_id: str, upload: Any) -> ContentUploadResponse:
        if not self._config.CONTENT_UPLOADS_ENABLED:
            raise ContentUploadModuleError(
                code="content_upload.disabled",
                status_code=503,
                safe_message="Content uploads are not enabled on this server.",
            )

        limits = self.reading_limits(user_id)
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
        claim_task = None
        outcome = None
        async with self._admission.reserve(str(user_id)):
            try:
                staged = await self._receive_to_staging(
                    source,
                    token=candidate_asset_id,
                    max_bytes=limits.max_bytes,
                )
                staged_path = staged.path
                claim_task = asyncio.create_task(
                    self._claim_received(
                        user_id=str(user_id),
                        candidate_asset_id=candidate_asset_id,
                        monthly_limit=limits.max_per_month,
                        sha256=staged.sha256,
                        size_bytes=staged.size_bytes,
                        format_name=format_name,
                        original_filename=original_filename,
                    )
                )
                try:
                    outcome = await asyncio.shield(claim_task)
                except asyncio.CancelledError:
                    outcome = await drain_task(claim_task)
                    if outcome.should_process:
                        self._schedule(
                            outcome.asset_id,
                            processing_id=outcome.processing_id,
                            after_current=True,
                        )
                    raise
            except ContentUploadModuleError:
                # Explicitly refused before commit: the claim never took ownership.
                if staged_path is not None:
                    await self._delete_intake(staged_path)
                raise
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
            except (ContentUploadStoreError, StorageError) as exc:
                capacity = (
                    isinstance(exc, StorageError)
                    and exc.code == "storage.capacity_exhausted"
                )
                raise ContentUploadModuleError(
                    code="content_upload.insufficient_storage"
                    if capacity
                    else "content_upload.storage_failed",
                    status_code=507 if capacity else 503,
                    safe_message="The content file could not be stored. Try again.",
                    retryable=True,
                ) from exc
            except BaseException:
                # An ambiguous commit may own this immutable input. Do not erase
                # it: restart reconciles the SQL intent or later stale orphan.
                if staged_path is not None and (
                    claim_task is None
                    or (outcome is not None and not outcome.should_process)
                ):
                    await self._delete_intake(staged_path)
                raise

        if outcome.asset_status in {"removing", "removed"}:
            if staged_path is not None:
                await self._delete_intake(staged_path)
            raise ContentUploadModuleError(
                code="content_upload.removed_by_admin",
                status_code=409,
                safe_message="This content was removed by the server administrator.",
            )

        if outcome.reused and not outcome.should_process and staged_path is not None:
            await self._delete_intake(staged_path)

        if outcome.asset_status == "ready":
            await _invalidate_content_users([str(user_id)])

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

        if outcome.should_process:
            self._schedule(
                outcome.asset_id,
                processing_id=outcome.processing_id,
                after_current=True,
            )
        elif outcome.asset_status == "queued":
            self._schedule(outcome.asset_id, processing_id=outcome.processing_id)

        return await self.get(
            user_id=str(user_id),
            upload_id=outcome.claim_id,
            reused=outcome.reused,
        )

    async def create_session(
        self,
        *,
        user_id: str,
        request: ContentUploadSessionCreate,
    ) -> ContentUploadSessionResponse:
        if not self._config.CONTENT_UPLOADS_ENABLED:
            raise ContentUploadModuleError(
                code="content_upload.disabled",
                status_code=503,
                safe_message="Content uploads are not enabled on this server.",
            )
        if request.content_kind not in {"audiobook", "comic"}:
            raise ContentUploadModuleError(
                code="content_upload.unsupported_format",
                status_code=415,
                safe_message="Choose a supported audiobook file.",
            )
        limits = intake_limits(
            self._config, self._policies, str(user_id), request.content_kind
        )
        if request.content_kind == "comic" and self._files is None:
            raise ContentUploadModuleError(
                code="content_upload.disabled",
                status_code=503,
                safe_message="Comic uploads are not available on this server.",
            )
        if len(request.files) > _MAX_SESSION_FILES:
            raise ContentUploadModuleError(
                code="content_upload.too_many_files",
                status_code=422,
                safe_message="This audiobook contains too many files.",
            )

        original_name = sanitize_original_filename(request.name)
        normalized_files: list[tuple[str, int]] = []
        seen_paths: set[str] = set()
        folded_paths: set[str] = set()
        total_size = 0
        try:
            for item in request.files:
                relative_path = normalize_audiobook_relative_path(item.relative_path)
                if (
                    relative_path in seen_paths
                    or relative_path.casefold() in folded_paths
                ):
                    raise AudiobookPackageError("content_upload.unsafe_archive")
                seen_paths.add(relative_path)
                folded_paths.add(relative_path.casefold())
                size_bytes = int(item.size_bytes)
                total_size += size_bytes
                normalized_files.append((relative_path, size_bytes))
        except AudiobookPackageError as exc:
            raise ContentUploadModuleError(
                code=exc.code,
                status_code=422,
                safe_message="The audiobook package contains an unsafe path.",
            ) from exc

        if total_size <= 0:
            raise ContentUploadModuleError(
                code="content_upload.empty",
                status_code=422,
                safe_message="The selected audiobook is empty.",
            )
        if total_size > limits.max_bytes:
            raise ContentUploadModuleError(
                code="content_upload.too_large",
                status_code=413,
                safe_message="The content package is too large.",
            )
        if request.input_kind in {"file", "zip"} and len(normalized_files) != 1:
            raise ContentUploadModuleError(
                code="content_upload.invalid_audiobook_package",
                status_code=422,
                safe_message="Choose one audiobook file or one ZIP package.",
            )
        if request.content_kind == "comic":
            if (
                request.input_kind != "file"
                or len(normalized_files) != 1
                or Path(normalized_files[0][0]).suffix.lower().lstrip(".")
                not in COMIC_UPLOAD_FORMATS
            ):
                raise ContentUploadModuleError(
                    code="content_upload.unsupported_format",
                    status_code=415,
                    safe_message="Choose one CBZ, CBR, ZIP, RAR or image-page EPUB comic.",
                )
        elif request.input_kind == "file":
            extension = Path(normalized_files[0][0]).suffix.lower()
            if extension not in _AUDIOBOOK_DIRECT_EXTENSIONS:
                raise ContentUploadModuleError(
                    code="content_upload.unsupported_audio_format",
                    status_code=415,
                    safe_message="Choose an MP3, M4A, M4B, or PCM WAV file.",
                )
        if (
            request.input_kind == "zip"
            and Path(normalized_files[0][0]).suffix.lower() != ".zip"
        ):
            raise ContentUploadModuleError(
                code="content_upload.invalid_audiobook_package",
                status_code=422,
                safe_message="Choose a ZIP audiobook package.",
            )

        session_id = str(uuid4())
        file_ids = [str(uuid4()) for _ in normalized_files]
        expires_at = utc_now() + timedelta(
            seconds=self._config.CONTENT_UPLOAD_SESSION_TTL_SECONDS
        )
        async with self._admission.reserve(str(user_id)):
            try:
                if limits.max_per_month is not None:
                    await self._expire_overdue_sessions(user_id=str(user_id))
                await self._reserve_session(session_id, total_size)
                task = asyncio.create_task(
                    self._initialize_received_session(
                        session_id=session_id,
                        file_ids=file_ids,
                        limits=limits,
                        normalized_files=normalized_files,
                        user_id=str(user_id),
                        content_kind=request.content_kind,
                        input_kind=request.input_kind,
                        original_name=original_name,
                        total_size=total_size,
                        expires_at=expires_at,
                    )
                )
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    # Drain before returning cancellation: a committed session
                    # remains discoverable, and never loses its staging directory.
                    await drain_task(task)
                    raise
            except ContentUploadInsufficientStorageError as exc:
                raise ContentUploadModuleError(
                    code="content_upload.insufficient_storage",
                    status_code=507,
                    safe_message="The server does not have enough free space for this upload.",
                    retryable=True,
                ) from exc
            except (ContentUploadStoreError, StorageError) as exc:
                capacity = (
                    isinstance(exc, StorageError)
                    and exc.code == "storage.capacity_exhausted"
                )
                raise ContentUploadModuleError(
                    code="content_upload.insufficient_storage"
                    if capacity
                    else "content_upload.storage_failed",
                    status_code=507 if capacity else 503,
                    safe_message="The audiobook upload could not be prepared. Try again.",
                    retryable=True,
                ) from exc

        log_event(
            logger,
            "content.upload.session_created",
            fields={
                "content_kind": request.content_kind,
                "input_kind": request.input_kind,
                "byte_size_bucket": _byte_size_bucket(total_size),
                "file_count": len(normalized_files),
            },
        )
        return await self.get_session(user_id=str(user_id), session_id=session_id)

    async def _initialize_received_session(
        self,
        *,
        session_id,
        file_ids,
        limits: IntakeLimits,
        normalized_files,
        user_id,
        content_kind,
        input_kind,
        original_name,
        total_size,
        expires_at,
    ) -> None:
        commit_attempted = False
        try:
            await _run_blocking_to_completion(
                self._store.ensure_capacity,
                required_bytes=total_size,
                min_free_bytes=self._config.CONTENT_UPLOAD_MIN_FREE_BYTES,
            )
            await _run_blocking_to_completion(
                self._store.initialize_session, session_id=session_id, file_ids=file_ids
            )
            async with self._write_session() as db:
                month = await reserve_month(
                    db, user_id, content_kind, limits.max_per_month
                )
                db.add(
                    ContentUploadSession(
                        id=session_id,
                        quota_month=month,
                        quota_max_bytes=limits.max_bytes
                        if content_kind == "audiobook"
                        and (
                            month is not None
                            or limits.max_bytes
                            < self._config.CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES
                        )
                        else None,
                        user_id=user_id,
                        content_kind=content_kind,
                        input_kind=input_kind,
                        original_name=original_name,
                        status="receiving",
                        total_size_bytes=total_size,
                        received_size_bytes=0,
                        file_count=len(normalized_files),
                        expires_at=expires_at,
                    )
                )
                db.add_all(
                    [
                        ContentUploadSessionFile(
                            id=file_id,
                            session_id=session_id,
                            ordinal=ordinal,
                            relative_path=relative_path,
                            size_bytes=size_bytes,
                            received_size_bytes=0,
                        )
                        for ordinal, (
                            file_id,
                            (relative_path, size_bytes),
                        ) in enumerate(zip(file_ids, normalized_files, strict=True))
                    ]
                )
                commit_attempted = True
                await db.commit()
        except BaseException:
            if not commit_attempted:
                await self._delete_session_intake(session_id)
            # Once COMMIT is attempted, preserve bytes and reservation even if
            # its acknowledgement is lost. SQL-driven recovery reconciles them.
            raise

    async def get_session(
        self, *, user_id: str, session_id: str
    ) -> ContentUploadSessionResponse:
        await self._expire_overdue_sessions(
            user_id=str(user_id), session_id=str(session_id)
        )
        projection = await self._get_session_projection(
            user_id=str(user_id), session_id=str(session_id)
        )
        if projection is None:
            raise self._session_not_found()
        return self._to_session_response(projection)

    async def list_active_sessions(
        self, *, user_id: str, limit: int = 20
    ) -> ContentUploadSessionListResponse:
        bounded_limit = min(max(int(limit), 1), 100)
        await self._expire_overdue_sessions(user_id=str(user_id))
        async with open_async_session(self._session_factory) as db:
            sessions = list(
                (
                    await db.scalars(
                        select(ContentUploadSession)
                        .options(selectinload(ContentUploadSession.files))
                        .where(ContentUploadSession.user_id == str(user_id))
                        .where(
                            ContentUploadSession.status.in_(
                                ("receiving", "finalizing", "linked")
                            )
                        )
                        .order_by(
                            ContentUploadSession.updated_at.desc(),
                            ContentUploadSession.id.desc(),
                        )
                        .limit(100)
                    )
                ).all()
            )
            projections = []
            for upload_session in sessions:
                upload = None
                if upload_session.claim_id:
                    upload = await self._load_projection(
                        db,
                        upload_id=upload_session.claim_id,
                        user_id=str(user_id),
                        allow_any_claim=False,
                    )
                projection = _SessionProjection(
                    session=upload_session,
                    files=tuple(upload_session.files),
                    upload=upload,
                )
                if (
                    upload_session.status == "linked"
                    and upload is not None
                    and _PUBLIC_STATUS.get(upload.asset.status, upload.asset.status)
                    in {"ready", "failed", "removed"}
                ):
                    continue
                projections.append(projection)
                if len(projections) >= bounded_limit:
                    break
        return ContentUploadSessionListResponse(
            items=[self._to_session_response(item) for item in projections]
        )

    @serialized("upload-session", lambda self, **kw: kw["session_id"])
    async def append_session_chunk(
        self,
        *,
        user_id: str,
        session_id: str,
        file_id: str,
        offset: int,
        payload: bytes,
    ) -> ContentUploadChunkResponse:
        if not payload or len(payload) > _CONTENT_UPLOAD_MAX_CHUNK_BYTES:
            raise ContentUploadModuleError(
                code="content_upload.invalid_request",
                status_code=422,
                safe_message="Upload one non-empty bounded chunk.",
            )
        requested_offset = int(offset)
        if requested_offset < 0:
            raise ContentUploadModuleError(
                code="content_upload.offset_mismatch",
                status_code=409,
                safe_message="Resume the upload from the server offset.",
                safe_params={"expected_offset": 0},
            )

        lock = self._session_mutation_locks.setdefault(str(session_id), asyncio.Lock())
        async with lock:
            async with open_async_session(self._session_factory) as db:
                row = (
                    await db.execute(
                        select(ContentUploadSession, ContentUploadSessionFile)
                        .join(
                            ContentUploadSessionFile,
                            ContentUploadSessionFile.session_id
                            == ContentUploadSession.id,
                        )
                        .where(ContentUploadSession.id == str(session_id))
                        .where(ContentUploadSession.user_id == str(user_id))
                        .where(ContentUploadSessionFile.id == str(file_id))
                    )
                ).one_or_none()
                if row is None:
                    raise self._session_not_found()
                upload_session, upload_file = row
                if self._session_has_expired(upload_session):
                    upload_session.status = "expired"
                    upload_session.error_code = "content_upload.session_expired"
                    upload_session.error_retryable = False
                    upload_session.updated_at = utc_now()
                    await db.commit()
                    expired = True
                else:
                    expired = False
                status_value = upload_session.status
                expected_offset = int(upload_file.received_size_bytes)
                declared_size = int(upload_file.size_bytes)
                total_size = int(upload_session.total_size_bytes)
                received_size = int(upload_session.received_size_bytes)
                content_kind = upload_session.content_kind
            if expired:
                await self._delete_session_intake(str(session_id))
                raise ContentUploadModuleError(
                    code="content_upload.session_expired",
                    status_code=410,
                    safe_message="This upload expired. Choose the files again.",
                )
            if status_value != "receiving":
                raise ContentUploadModuleError(
                    code="content_upload.session_not_receiving",
                    status_code=409,
                    safe_message="This upload is no longer receiving bytes.",
                )
            if requested_offset != expected_offset:
                raise ContentUploadModuleError(
                    code="content_upload.offset_mismatch",
                    status_code=409,
                    safe_message="Resume the upload from the server offset.",
                    safe_params={"expected_offset": expected_offset},
                )
            new_offset = expected_offset + len(payload)
            if new_offset > declared_size:
                raise ContentUploadModuleError(
                    code="content_upload.too_large",
                    status_code=413,
                    safe_message="The uploaded bytes exceed the declared file size.",
                )

            path = self._store.session_file_path(
                session_id=str(session_id), file_id=str(file_id)
            )
            try:
                reservation = await self._reserve_session(
                    str(session_id), total_size, received_size
                )
                physical_size = await asyncio.to_thread(lambda: path.stat().st_size)
                if physical_size > expected_offset:
                    await _run_blocking_to_completion(
                        self._store.truncate_session_file,
                        session_id=str(session_id),
                        file_id=str(file_id),
                        size_bytes=expected_offset,
                    )
                elif physical_size < expected_offset:
                    raise ContentUploadStoreError(
                        "managed upload staging file was shorter than its durable offset"
                    )
                await _run_blocking_to_completion(
                    self._store.append_session_chunk,
                    session_id=str(session_id),
                    file_id=str(file_id),
                    offset=expected_offset,
                    payload=payload,
                    min_free_bytes=self._config.CONTENT_UPLOAD_MIN_FREE_BYTES,
                )
            except ContentUploadInsufficientStorageError as exc:
                raise ContentUploadModuleError(
                    code="content_upload.insufficient_storage",
                    status_code=507,
                    safe_message="The server does not have enough free space for this upload.",
                    retryable=True,
                ) from exc
            except (OSError, ContentUploadStoreError, StorageError) as exc:
                capacity = (
                    isinstance(exc, StorageError)
                    and exc.code == "storage.capacity_exhausted"
                )
                raise ContentUploadModuleError(
                    code="content_upload.insufficient_storage"
                    if capacity
                    else "content_upload.storage_failed",
                    status_code=507 if capacity else 503,
                    safe_message="The audiobook chunk could not be stored. Try again.",
                    retryable=True,
                ) from exc

            committed = False
            try:
                now = utc_now()
                next_expiry = now + timedelta(
                    seconds=self._config.CONTENT_UPLOAD_SESSION_TTL_SECONDS
                )
                async with open_async_session(self._session_factory) as db:
                    file_update = await db.execute(
                        update(ContentUploadSessionFile)
                        .where(ContentUploadSessionFile.id == str(file_id))
                        .where(ContentUploadSessionFile.session_id == str(session_id))
                        .where(
                            ContentUploadSessionFile.received_size_bytes
                            == expected_offset
                        )
                        .values(received_size_bytes=new_offset, updated_at=now)
                    )
                    session_update = await db.execute(
                        update(ContentUploadSession)
                        .where(ContentUploadSession.id == str(session_id))
                        .where(ContentUploadSession.user_id == str(user_id))
                        .where(ContentUploadSession.status == "receiving")
                        .where(
                            ContentUploadSession.received_size_bytes + len(payload)
                            <= ContentUploadSession.total_size_bytes
                        )
                        .values(
                            received_size_bytes=(
                                ContentUploadSession.received_size_bytes + len(payload)
                            ),
                            expires_at=next_expiry,
                            updated_at=now,
                        )
                    )
                    if (
                        int(file_update.rowcount or 0) != 1
                        or int(session_update.rowcount or 0) != 1
                    ):
                        await db.rollback()
                    else:
                        await db.commit()
                        committed = True
                if not committed:
                    raise ContentUploadModuleError(
                        code="content_upload.offset_mismatch",
                        status_code=409,
                        safe_message="Resume the upload from the server offset.",
                        safe_params={"expected_offset": expected_offset},
                    )
            except BaseException:
                # COMMIT may have succeeded without an acknowledgement. Never
                # truncate against the old offset here. The next request/restart
                # reads SQL again and removes only bytes beyond its durable offset.
                raise
            if reservation is not None:
                reservation.account_written(received_size + len(payload))

            log_event(
                logger,
                "content.upload.chunk_committed",
                fields={
                    "content_kind": content_kind,
                    "byte_size_bucket": _byte_size_bucket(len(payload)),
                },
            )
            projection = await self._get_session_projection(
                user_id=str(user_id), session_id=str(session_id)
            )
            if projection is None:
                raise self._session_not_found()
            return ContentUploadChunkResponse(
                file_id=str(file_id),
                received_size_bytes=new_offset,
                session_received_size_bytes=int(projection.session.received_size_bytes),
                session_total_size_bytes=int(projection.session.total_size_bytes),
            )

    async def complete_session(
        self, *, user_id: str, session_id: str
    ) -> ContentUploadSessionResponse:
        task = asyncio.create_task(
            self._complete_received_session(user_id=user_id, session_id=session_id)
        )
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # A disappearing HTTP caller must not strand the committed winner
            # between finalizing admission and scheduling its one logical job.
            await drain_task(task)
            raise

    @serialized("upload-session", lambda self, **kw: kw["session_id"])
    async def _complete_received_session(
        self, *, user_id: str, session_id: str
    ) -> ContentUploadSessionResponse:
        lock = self._session_mutation_locks.setdefault(str(session_id), asyncio.Lock())
        should_schedule = False
        async with lock:
            async with self._write_session() as db:
                upload_session = await db.scalar(
                    with_for_update_if_supported(
                        select(ContentUploadSession)
                        .options(selectinload(ContentUploadSession.files))
                        .where(ContentUploadSession.id == str(session_id))
                        .where(ContentUploadSession.user_id == str(user_id))
                        .execution_options(populate_existing=True),
                        db,
                    )
                )
                if upload_session is None:
                    raise self._session_not_found()
                if self._session_has_expired(upload_session):
                    upload_session.status = "expired"
                    upload_session.error_code = "content_upload.session_expired"
                    upload_session.error_retryable = False
                    upload_session.updated_at = utc_now()
                    await db.commit()
                    expired = True
                else:
                    expired = False
                if expired:
                    pass
                elif upload_session.status == "receiving":
                    incomplete = any(
                        int(item.received_size_bytes) != int(item.size_bytes)
                        for item in upload_session.files
                    )
                    if incomplete or int(upload_session.received_size_bytes) != int(
                        upload_session.total_size_bytes
                    ):
                        raise ContentUploadModuleError(
                            code="content_upload.incomplete_transfer",
                            status_code=409,
                            safe_message="Finish uploading every file before adding the audiobook.",
                        )
                    upload_session.status = "finalizing"
                    upload_session.error_code = None
                    upload_session.error_retryable = False
                    upload_session.updated_at = utc_now()
                    await db.commit()
                    should_schedule = True
                elif upload_session.status == "finalizing":
                    # The committed transition is the durable processing intent.
                    # Only its winner schedules; restart reconciliation resumes
                    # an interrupted intent. Repeated HTTP completion is a read,
                    # not permission to start another validator/publication.
                    pass
                elif upload_session.status not in {"linked", "failed"}:
                    raise ContentUploadModuleError(
                        code="content_upload.session_not_receiving",
                        status_code=409,
                        safe_message="This upload cannot be completed.",
                    )
        if expired:
            await self._delete_session_intake(str(session_id))
            raise ContentUploadModuleError(
                code="content_upload.session_expired",
                status_code=410,
                safe_message="This upload expired. Choose the files again.",
            )
        if should_schedule:
            self._schedule_session(str(session_id))
        return await self.get_session(user_id=str(user_id), session_id=str(session_id))

    @serialized("upload-session", lambda self, **kw: kw["session_id"])
    async def cancel_session(
        self, *, user_id: str, session_id: str
    ) -> ContentUploadSessionResponse:
        lock = self._session_mutation_locks.setdefault(str(session_id), asyncio.Lock())
        async with lock:
            async with self._write_session() as db:
                upload_session = await db.scalar(
                    with_for_update_if_supported(
                        select(ContentUploadSession)
                        .options(selectinload(ContentUploadSession.files))
                        .where(ContentUploadSession.id == str(session_id))
                        .where(ContentUploadSession.user_id == str(user_id))
                        .execution_options(populate_existing=True),
                        db,
                    )
                )
                if upload_session is None:
                    raise self._session_not_found()
                if upload_session.status == "receiving":
                    upload_session.status = "canceled"
                    upload_session.error_code = None
                    upload_session.error_retryable = False
                    upload_session.updated_at = utc_now()
                    await db.commit()
                elif upload_session.status != "canceled":
                    raise ContentUploadModuleError(
                        code="content_upload.session_not_receiving",
                        status_code=409,
                        safe_message="This upload can no longer be canceled.",
                    )
        await self._delete_session_intake(str(session_id))
        return await self.get_session(user_id=str(user_id), session_id=str(session_id))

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

    async def reconcile_preparations(self):
        """Startup only, before any upload worker or request admission starts."""
        from app.services.content.upload.file_recovery import (
            PreparationRecovery,
            release_abandoned_upload_preparations,
        )

        if self._files is None:
            return PreparationRecovery()
        return await release_abandoned_upload_preparations(
            self._files, self._session_factory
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
                            ContentUploadAsset.content_kind,
                            ContentUploadAsset.format,
                            ContentUploadAsset.size_bytes,
                            ContentUploadAsset.status,
                            ContentUploadAsset.processing_id,
                        )
                        .where(ContentUploadAsset.status.in_(recoverable_statuses))
                        .order_by(
                            ContentUploadAsset.created_at,
                            ContentUploadAsset.id,
                        )
                    )
                ).all()
            )
        if self._files is not None:
            # Restore all durable input capacity before scheduling any preparation
            # or accepting new HTTP transfers. A reduced budget fails startup
            # closed rather than deleting valid received input to make room.
            await self._expire_overdue_sessions()
            async with open_async_session(self._session_factory) as db:
                received_sessions = list(
                    (
                        await db.execute(
                            select(
                                ContentUploadSession.id,
                                ContentUploadSession.total_size_bytes,
                                ContentUploadSession.received_size_bytes,
                            ).where(
                                ContentUploadSession.status.in_(
                                    ("receiving", "finalizing")
                                )
                            )
                        )
                    ).all()
                )
            for received in received_sessions:
                await self._reserve_session(
                    str(received.id),
                    int(received.total_size_bytes),
                    int(received.received_size_bytes),
                )
            for row in rows:
                if row.content_kind == "reading" and row.status != "removing":
                    await self._reserve_intake(
                        str(row.processing_id or row.id),
                        int(row.size_bytes),
                        received=True,
                    )
        owned_asset_ids = {str(row.id) for row in rows} | {
            str(row.processing_id) for row in rows if row.processing_id is not None
        }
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
                    staged = self._store.staged_path(str(row.processing_id or row.id))
                    if staged.exists():
                        await _run_blocking_to_completion(
                            self._store.delete_staged, staged
                        )
                    if not (
                        self._files is not None
                        and row.content_kind in {"audiobook", "comic"}
                    ):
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
                            processing_id=row.processing_id or row.id,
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
        session_scheduled = await self._recover_sessions()
        log_event(
            logger,
            "content.upload.recovery_completed",
            fields={
                "candidate_count": len(rows),
                "scheduled_count": scheduled,
                "session_scheduled_count": session_scheduled,
            },
        )
        return scheduled + session_scheduled

    async def _recover_sessions(self) -> int:
        async with open_async_session(self._session_factory) as db:
            sessions = list(
                (
                    await db.scalars(
                        select(ContentUploadSession)
                        .options(selectinload(ContentUploadSession.files))
                        .where(
                            ContentUploadSession.status.in_(("receiving", "finalizing"))
                        )
                        .order_by(
                            ContentUploadSession.created_at,
                            ContentUploadSession.id,
                        )
                    )
                ).all()
            )
        active_ids = {str(item.id) for item in sessions}
        scheduled = 0
        for upload_session in sessions:
            session_id = str(upload_session.id)
            # Asset recovery may already have handed this exact intent to its
            # session task. Do not reconcile/delete its files under that worker.
            if self._tasks.is_active(f"session:{session_id}"):
                continue
            if self._session_has_expired(upload_session):
                async with open_async_session(self._session_factory) as db:
                    stored = await db.get(ContentUploadSession, session_id)
                    if stored is not None and stored.status == "receiving":
                        stored.status = "expired"
                        stored.error_code = "content_upload.session_expired"
                        stored.error_retryable = False
                        stored.updated_at = utc_now()
                        await db.commit()
                await self._delete_session_intake(session_id)
                active_ids.discard(session_id)
                continue

            reconciled = True
            for item in upload_session.files:
                try:
                    path = self._store.session_file_path(
                        session_id=session_id, file_id=item.id
                    )
                    physical_size = await asyncio.to_thread(
                        lambda candidate=path: candidate.stat().st_size
                    )
                    durable_size = int(item.received_size_bytes)
                    if physical_size < durable_size:
                        reconciled = False
                        break
                    if physical_size > durable_size:
                        await _run_blocking_to_completion(
                            self._store.truncate_session_file,
                            session_id=session_id,
                            file_id=item.id,
                            size_bytes=durable_size,
                        )
                except (OSError, ContentUploadStoreError):
                    reconciled = False
                    break
            if not reconciled:
                await self._mark_session_failed(
                    session_id,
                    "content_upload.storage_failed",
                    retryable=True,
                )
                await self._delete_session_intake(session_id)
                active_ids.discard(session_id)
                continue
            if upload_session.status == "finalizing":
                scheduled += int(self._schedule_session(session_id))

        physical_ids = await asyncio.to_thread(self._store.session_ids)
        for stale_session_id in physical_ids - active_ids:
            await self._delete_session_intake(stale_session_id)
        return scheduled

    async def _resume_pending_asset(self, row: Any) -> bool:
        asset_id = str(row.id)
        processing_id = str(row.processing_id or row.id)
        if self._tasks.is_active(asset_id):
            return False
        if row.status == "removing":
            return self._schedule_removal(asset_id)
        if str(row.content_kind) == "audiobook":
            return await self._resume_pending_audiobook_asset(row)
        if str(row.content_kind) == "comic" and self._files is not None:
            return await self._resume_pending_managed_audiobook(row)
        if self._files is not None:
            staged = self._store.staged_path(processing_id)
            if not await self._file_matches_asset(
                staged, sha256=str(row.sha256), size_bytes=int(row.size_bytes)
            ):
                await self._mark_failed(
                    asset_id,
                    "content_upload.storage_failed",
                    retryable=True,
                    processing_id=processing_id,
                )
                await self._delete_intake(staged)
                return False
            await self._reserve_intake(
                processing_id, int(row.size_bytes), received=True
            )
            async with self._write_session() as db:
                asset = await self._lock_asset(db, asset_id)
                if (
                    asset is None
                    or asset.status not in _ACTIVE_ASSET_STATUSES
                    or not _matches_processing(asset, processing_id)
                ):
                    return False
                asset.status = "queued"
                asset.updated_at = utc_now()
                await db.commit()
            return self._schedule(asset_id, processing_id=processing_id)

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
                    processing_id=processing_id,
                )
                return False
            if not await self._prepare_recovered_publication(
                asset_id, published, processing_id=processing_id
            ):
                return False
            if await self._complete_if_indexed(asset_id, processing_id=processing_id):
                return False
            return self._schedule_indexing(
                asset_id,
                published,
                format_name=str(row.format),
                processing_id=processing_id,
            )

        staged_path = self._store.staged_path(processing_id)
        if row.status != "indexing" and staged_path.is_file():
            if await self._file_matches_asset(
                staged_path,
                sha256=str(row.sha256),
                size_bytes=int(row.size_bytes),
            ):
                # Startup owns recovery after the previous process/native tree
                # stopped. Reset this same nonterminal intent, never a failed one.
                async with self._write_session() as db:
                    asset = await self._lock_asset(db, asset_id)
                    if (
                        asset is None
                        or asset.status not in _ACTIVE_ASSET_STATUSES
                        or not _matches_processing(asset, processing_id)
                    ):
                        return False
                    asset.status = "queued"
                    asset.updated_at = utc_now()
                    await db.commit()
                return self._schedule(asset_id, processing_id=processing_id)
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
            processing_id=processing_id,
        )
        return False

    def _audiobook_work_lock(self, key: str):
        if current_deployment() is not None:
            return resource_lock("audiobook-work", key)
        return self._audiobook_work_locks.setdefault(key, asyncio.Lock())

    async def _audiobook_generation_active(
        self,
        asset_id: str,
        processing_id: str,
        *,
        statuses=_ACTIVE_ASSET_STATUSES,
        content_kind="audiobook",
    ) -> bool:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            return bool(
                asset is not None
                and asset.content_kind == content_kind
                and asset.status in statuses
                and _matches_processing(asset, processing_id)
            )

    async def _resume_pending_audiobook_asset(self, row: Any) -> bool:
        if self._files is not None:
            return await self._resume_pending_managed_audiobook(row)
        asset_id = str(row.id)
        processing_id = str(row.processing_id or row.id)
        async with self._audiobook_work_lock(asset_id):
            if not await self._audiobook_generation_active(asset_id, processing_id):
                return False
            owner = None
            if row.processing_id is not None:
                async with open_async_session(self._session_factory) as db:
                    owner = (
                        await db.execute(
                            select(
                                ContentUploadSession.status,
                                ContentUploadSession.claim_id,
                            ).where(ContentUploadSession.id == processing_id)
                        )
                    ).one_or_none()
                if owner is None or owner.status not in {"finalizing", "linked"}:
                    await self._mark_failed(
                        asset_id,
                        "content_upload.storage_failed",
                        retryable=True,
                        processing_id=processing_id,
                    )
                    await self._discard_failed_audiobook_publication(
                        asset_id, None, processing_id=processing_id
                    )
                    return False
            published = await asyncio.to_thread(
                self._store.find_published_audiobook, asset_id=asset_id
            )
            if published is not None:
                async with self._write_session() as db:
                    asset = await self._lock_asset(db, asset_id)
                    if (
                        asset is None
                        or asset.status not in _ACTIVE_ASSET_STATUSES
                        or not _matches_processing(asset, processing_id)
                    ):
                        return False
                    asset.status = "indexing"
                    asset.storage_rel_path = published.storage_rel_path
                    asset.processing_started_at = utc_now()
                    asset.updated_at = utc_now()
                    await db.commit()
                # Publication can have survived a stop before the owner's
                # session was linked. Do not require its now-unneeded input.
                if (
                    owner is not None
                    and owner.status == "finalizing"
                    and owner.claim_id
                ):
                    await self._link_session(processing_id, str(owner.claim_id))
                if await self._complete_audiobook_if_indexed(
                    asset_id, processing_id=processing_id
                ):
                    return False
                return self._schedule_audiobook_indexing(
                    asset_id, published, processing_id=processing_id
                )

            async with open_async_session(self._session_factory) as db:
                statement = select(ContentUploadSession.id).where(
                    ContentUploadSession.claim_id.in_(
                        select(ContentUploadClaim.id).where(
                            ContentUploadClaim.asset_id == asset_id
                        )
                    ),
                    ContentUploadSession.status == "finalizing",
                )
                if row.processing_id is not None:
                    statement = statement.where(
                        ContentUploadSession.id == processing_id
                    )
                finalizing_session_id = await db.scalar(
                    statement.order_by(ContentUploadSession.created_at).limit(1)
                )
            if finalizing_session_id:
                return self._schedule_session(str(finalizing_session_id))
            await self._mark_failed(
                asset_id,
                "content_upload.storage_failed",
                retryable=True,
                processing_id=processing_id,
            )
            return False

    async def shutdown(self) -> None:
        try:
            await self._tasks.cancel_all()
        finally:
            for reservations in (self._intake_reservations, self._session_reservations):
                for reservation in reservations.values():
                    reservation.release()
                reservations.clear()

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

    def _schedule(
        self, asset_id: str, *, processing_id: str | None = None, after_current=False
    ) -> bool:
        if not self._schedule_background:
            return False
        return self._tasks.schedule(
            asset_id,
            lambda: self._process_asset(asset_id, processing_id=processing_id),
            after_current=after_current,
        )

    def _schedule_indexing(
        self,
        asset_id: str,
        published: PublishedUpload,
        *,
        format_name: str,
        processing_id: str | None = None,
    ) -> bool:
        if not self._schedule_background:
            return False
        return self._tasks.schedule(
            asset_id,
            lambda: self._resume_indexing(
                asset_id,
                published,
                format_name=format_name,
                processing_id=processing_id,
            ),
        )

    def _schedule_removal(self, asset_id: str) -> bool:
        if not self._schedule_background:
            return False
        return self._tasks.schedule(
            asset_id,
            lambda: self._finish_removal(asset_id),
        )

    def _schedule_audiobook_indexing(
        self, asset_id: str, published: PublishedUpload, *, processing_id: str
    ) -> bool:
        if not self._schedule_background:
            return False

        async def owned_indexing():
            async with self._audiobook_work_lock(asset_id):
                await self._resume_audiobook_indexing(
                    asset_id, published, processing_id=processing_id
                )

        return self._tasks.schedule(asset_id, owned_indexing)

    def _schedule_session(self, session_id: str) -> bool:
        if not self._schedule_background:
            return False
        task_id = f"session:{session_id}"
        return self._tasks.schedule(
            task_id,
            lambda: self._finalize_session(session_id),
        )

    async def _finalize_session(self, session_id: str) -> None:
        async with self._audiobook_work_lock(f"session:{session_id}"):
            async with open_async_session(self._session_factory) as db:
                kind = await db.scalar(
                    select(ContentUploadSession.content_kind).where(
                        ContentUploadSession.id == session_id
                    )
                )
            if kind == "comic":
                await self._finalize_comic_session(session_id)
            elif kind == "audiobook":
                await self._finalize_audiobook_session(session_id)

    async def _finalize_comic_session(self, session_id: str) -> None:
        """One received Comic archive, never a filesystem inventory scan."""
        phase = "validation"
        files = self._files
        try:
            if files is None or files.workspaces is None:
                raise StorageError("storage.materialization_unconfigured")
            projection = await self._get_session_projection_by_id(session_id)
            if projection is None or projection.session.status != "finalizing":
                return
            received = projection.session
            prior = projection.upload
            if prior is not None:
                if prior.asset.status in {"failed", "removed", "removing"}:
                    await self._mark_session_failed(
                        session_id,
                        prior.asset.error_code or "content_upload.storage_failed",
                        retryable=prior.asset.error_retryable,
                    )
                    return
                if prior.asset.status == "ready" or (
                    prior.asset.processing_id is not None
                    and prior.asset.processing_id != session_id
                ):
                    await self._link_session(session_id, prior.claim.id)
                    await self._delete_session_intake(session_id)
                    return
            if len(projection.files) != 1:
                raise ContentUploadStoreError("Invalid received comic component count")
            component = projection.files[0]
            size = int(received.total_size_bytes)
            await self._reserve_session(
                session_id, size, int(received.received_size_bytes)
            )
            source = self._store.session_file_path(
                session_id=session_id, file_id=component.id
            )
            identity = await files.work.run(fingerprint, source)
            format_name = Path(component.relative_path).suffix.lower().lstrip(".")
            if identity.size_bytes != size or size != int(
                component.received_size_bytes
            ):
                raise ContentUploadStoreError("Received comic input changed")
            media_type = (
                "application/epub+zip"
                if format_name == "epub"
                else "application/vnd.rar"
                if format_name in {"rar", "cbr"}
                else "application/zip"
            )
            outcome = await self._claim_session_package(
                session_id=session_id,
                user_id=received.user_id,
                fingerprint=identity.sha256,
                size_bytes=size,
                title="Comic",
                original_name=received.original_name,
                content_kind="comic",
                format_name=format_name,
                media_type=media_type,
            )
            if outcome.asset_status in {"failed", "removed", "removing"}:
                await self._mark_session_failed(
                    session_id, "content_upload.storage_failed", retryable=True
                )
                return
            if not outcome.should_publish:
                if outcome.asset_status == "ready":
                    await _invalidate_content_users([received.user_id])
                await self._link_session(session_id, outcome.claim_id)
                await self._delete_session_intake(session_id)
                return
            async with self._audiobook_work_lock(outcome.asset_id):
                target = await self._managed_session_target(
                    outcome.asset_id, session_id, content_kind="comic"
                )
                if target is None:
                    return
                # No archive extraction tree: at most one fallback original page,
                # native scratch and two bounded candidate/directory envelopes.
                ceiling = 2 * self._config.COMIC_ARCHIVE_MAX_PAGE_BYTES + 64 * 1024**2
                async with files.workspaces.acquire(ceiling) as workspace:
                    limits = {
                        name: getattr(self._config, name)
                        for name in type(self._config).model_fields
                        if name.startswith("COMIC_ARCHIVE_")
                    }
                    prepared = await run_in_fresh_process(
                        partial(
                            prepare_comic_generation,
                            identity=identity,
                            item_id=target.book_id,
                            format_name=format_name,
                            limits=limits,
                        ),
                        source,
                        workspace.root,
                        timeout_seconds=_VALIDATION_TIMEOUT_SECONDS,
                        max_rss_bytes=_VALIDATION_MAX_RSS_BYTES,
                        workspace=workspace,
                    )
                    if prepared.summary is None:
                        await self._mark_session_failed(
                            session_id,
                            prepared.error_code
                            or "content_upload.invalid_comic_package",
                            retryable=False,
                        )
                        return
                    phase = "publication"
                    async with publish_comic_candidate(
                        files,
                        self._session_factory,
                        operation_key=f"upload:{session_id}",
                        source=source,
                        output_dir=workspace.root / "candidate",
                        summary=prepared.summary,
                    ) as candidate:
                        phase = "indexing"
                        if not await self._activate_managed_session(
                            outcome.asset_id, session_id, target, candidate
                        ):
                            return
            await self._delete_session_intake(session_id)
        except asyncio.CancelledError:
            raise
        except (StorageError, ContentUploadInsufficientStorageError) as exc:
            capacity = (
                isinstance(exc, ContentUploadInsufficientStorageError)
                or exc.code == "storage.capacity_exhausted"
            )
            await self._mark_session_failed(
                session_id,
                "content_upload.insufficient_storage"
                if capacity
                else "content_upload.storage_failed",
                retryable=True,
            )
        except (FreshProcessLimitError, FreshProcessWorkerError) as exc:
            capacity = isinstance(exc, FreshProcessLimitError) and exc.limit_kind in {
                "disk",
                "free_disk",
            }
            await self._mark_session_failed(
                session_id,
                "content_upload.insufficient_storage"
                if capacity
                else "content_upload.invalid_comic_package",
                retryable=capacity,
            )
        except Exception as exc:
            log_event(
                logger,
                "content.upload.processing_failed",
                level=logging.WARNING,
                fields={
                    "content_kind": "comic",
                    "phase": phase,
                    "exception_class": type(exc).__name__,
                },
            )
            await self._mark_session_failed(
                session_id,
                "content_upload.invalid_comic_package"
                if phase == "validation"
                else "content_upload.storage_failed",
                retryable=phase != "validation",
            )
        finally:
            projection = await self._get_session_projection_by_id(session_id)
            if projection is not None and projection.session.status in {
                "failed",
                "canceled",
                "expired",
            }:
                await self._delete_session_intake(session_id)

    async def _finalize_audiobook_session(self, session_id: str) -> None:
        work_dir: Path | None = None
        published: PublishedUpload | None = None
        outcome: _AudiobookClaimOutcome | None = None
        publication_scope = AsyncExitStack()
        publication_locked = False
        workspace_scope = AsyncExitStack()
        phase = "validation"
        try:
            async with open_async_session(self._session_factory) as db:
                upload_session = await db.scalar(
                    select(ContentUploadSession)
                    .options(selectinload(ContentUploadSession.files))
                    .where(ContentUploadSession.id == str(session_id))
                )
                if upload_session is None or upload_session.status != "finalizing":
                    return
                session_user_id = str(upload_session.user_id)
                max_bytes = min(
                    self._config.CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES,
                    upload_session.quota_max_bytes
                    or self._config.CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES,
                )
                input_kind = str(upload_session.input_kind)
                original_name = str(upload_session.original_name)
                session_files = tuple(
                    (str(item.id), str(item.relative_path), int(item.size_bytes))
                    for item in upload_session.files
                )
                previous = (
                    (
                        await db.execute(
                            select(
                                ContentUploadClaim.id,
                                ContentUploadAsset.status,
                                ContentUploadAsset.processing_id,
                                ContentUploadAsset.error_code,
                                ContentUploadAsset.error_retryable,
                            )
                            .join(
                                ContentUploadAsset,
                                ContentUploadAsset.id == ContentUploadClaim.asset_id,
                            )
                            .where(ContentUploadClaim.id == upload_session.claim_id)
                        )
                    ).one_or_none()
                    if upload_session.claim_id
                    else None
                )

            if previous is not None:
                if previous.status == "failed":
                    await self._mark_session_failed(
                        str(session_id),
                        previous.error_code or "content_upload.storage_failed",
                        retryable=previous.error_retryable,
                    )
                    return
                if previous.status == "ready" or (
                    previous.processing_id is not None
                    and previous.processing_id != str(session_id)
                ):
                    # A replay of a joined intake is not a new validator or a
                    # fresh inclusion, even after another intake became owner.
                    await self._link_session(str(session_id), str(previous.id))
                    await self._delete_session_intake(str(session_id))
                    return

            files = [
                AudiobookPackageFile(
                    relative_path=relative_path,
                    physical_path=str(
                        self._store.session_file_path(
                            session_id=str(session_id), file_id=file_id
                        )
                    ),
                    size_bytes=size_bytes,
                )
                for file_id, relative_path, size_bytes in session_files
            ]
            started_at = time.monotonic()
            if self._files is not None:
                received_size = sum(item.size_bytes for item in files)
                await self._reserve_session(
                    str(session_id), received_size, received_size
                )
                work_dir, result = await self._prepare_managed_audiobook(
                    files, input_kind, workspace_scope, max_bytes
                )
            else:
                await _run_blocking_to_completion(
                    self._store.ensure_capacity,
                    required_bytes=sum(item.size_bytes for item in files),
                    min_free_bytes=self._config.CONTENT_UPLOAD_MIN_FREE_BYTES,
                )
                work_dir = await _run_blocking_to_completion(
                    self._store.create_audiobook_work_dir, str(session_id)
                )
                result = await self._audiobook_validation_runner(
                    files,
                    input_kind,
                    original_name,
                    work_dir,
                    max_bytes,
                )
            log_event(
                logger,
                "content.upload.validation_completed",
                fields={
                    "content_kind": "audiobook",
                    "input_kind": input_kind,
                    "outcome": "succeeded" if result.ok else "failed",
                    "error_code": result.error_code,
                    "retryable": result.retryable,
                    "duration_ms": _duration_ms(started_at),
                },
            )
            if not result.ok or result.package is None:
                await self._mark_session_failed(
                    str(session_id),
                    result.error_code or "content_upload.invalid_audiobook_package",
                    retryable=result.retryable,
                )
                return

            package = result.package
            phase = "publication"
            outcome = await self._claim_audiobook_package(
                session_id=str(session_id),
                user_id=session_user_id,
                fingerprint=package.fingerprint,
                size_bytes=package.size_bytes,
                title=package.title,
                original_name=original_name,
            )
            if outcome.asset_status in {"removing", "removed"}:
                await self._mark_session_failed(
                    str(session_id),
                    "content_upload.removed_by_admin",
                    retryable=False,
                )
                return

            if outcome.asset_status == "failed":
                await self._mark_session_failed(
                    str(session_id), "content_upload.storage_failed", retryable=True
                )
                return

            if outcome.should_publish:
                await publication_scope.enter_async_context(
                    self._audiobook_work_lock(outcome.asset_id)
                )
                publication_locked = True
                if not await self._audiobook_generation_active(
                    outcome.asset_id, str(session_id), statuses={"publishing"}
                ):
                    return
                if self._files is not None:
                    target = await self._managed_audiobook_target(
                        outcome.asset_id, str(session_id)
                    )
                    if target is None:
                        return
                    # The validator-bound manifest must remain unchanged. Only the
                    # metadata builder binds the stable domain ID; no second probe.
                    summary = await self._files.work.run(
                        build_audiobook_import_candidate,
                        work_dir,
                        book_id=target.book_id,
                        package=package,
                    )
                    async with publish_audiobook_candidate(
                        self._files,
                        self._session_factory,
                        operation_key=f"upload:{session_id}",
                        work_dir=work_dir,
                        summary=summary,
                    ) as candidate:
                        phase = "indexing"
                        if not await self._activate_managed_audiobook(
                            outcome.asset_id, str(session_id), target, candidate
                        ):
                            return
                else:
                    await _run_blocking_to_completion(
                        self._store.finalize_audiobook_manifest,
                        work_dir,
                        asset_id=outcome.asset_id,
                        fingerprint=package.fingerprint,
                    )
                    published = await _run_blocking_to_completion(
                        self._store.publish_audiobook,
                        work_dir,
                        asset_id=outcome.asset_id,
                        fingerprint=package.fingerprint,
                    )
                    work_dir = None
                    if not await self._begin_audiobook_indexing(
                        session_id=str(session_id),
                        asset_id=outcome.asset_id,
                        published=published,
                        title=package.title,
                    ):
                        return
                    phase = "indexing"
                    await self._resume_audiobook_indexing(
                        outcome.asset_id, published, processing_id=str(session_id)
                    )
            else:
                if outcome.asset_status == "ready":
                    await _invalidate_content_users([session_user_id])
                await self._link_session(str(session_id), outcome.claim_id)

            await self._delete_session_intake(str(session_id))
            log_event(
                logger,
                "content.upload.session_completed",
                fields={
                    "content_kind": "audiobook",
                    "input_kind": input_kind,
                    "reused": outcome.reused,
                },
            )
        except asyncio.CancelledError:
            raise
        except ContentUploadInsufficientStorageError:
            await self._mark_session_failed(
                str(session_id),
                "content_upload.insufficient_storage",
                retryable=True,
            )
        except StorageError as exc:
            await self._mark_session_failed(
                str(session_id),
                "content_upload.insufficient_storage"
                if exc.code == "storage.capacity_exhausted"
                else "content_upload.storage_failed",
                retryable=True,
            )
        except (FreshProcessLimitError, FreshProcessWorkerError) as exc:
            capacity = isinstance(exc, FreshProcessLimitError) and exc.limit_kind in {
                "disk",
                "free_disk",
            }
            await self._mark_session_failed(
                str(session_id),
                "content_upload.insufficient_storage"
                if capacity
                else "content_upload.invalid_audiobook_package",
                retryable=capacity,
            )
        except Exception as exc:
            log_event(
                logger,
                "content.upload.processing_failed",
                level=logging.WARNING,
                fields={
                    "content_kind": "audiobook",
                    "phase": phase,
                    "exception_class": type(exc).__name__,
                },
            )
            await self._mark_session_failed(
                str(session_id),
                (
                    "content_upload.index_failed"
                    if phase == "indexing"
                    else "content_upload.storage_failed"
                ),
                retryable=phase != "validation",
            )
        finally:
            try:
                if publication_locked and outcome is not None:
                    # Also find a publication whose atomic rename succeeded but
                    # whose return/next SQL phase failed. Never delete Ready or
                    # a different generation, including a freshly claimed retry.
                    await self._discard_failed_audiobook_publication(
                        outcome.asset_id, published, processing_id=str(session_id)
                    )
                if work_dir is not None and self._files is None:
                    try:
                        await _run_blocking_to_completion(
                            self._store.delete_audiobook_work_dir, work_dir
                        )
                    except Exception:
                        pass
                projection = await self._get_session_projection_by_id(str(session_id))
                if projection is not None and projection.session.status in {
                    "failed",
                    "canceled",
                    "expired",
                }:
                    await self._delete_session_intake(str(session_id))
            finally:
                try:
                    await workspace_scope.aclose()
                finally:
                    await publication_scope.aclose()

    async def _prepare_managed_audiobook(self, inputs, input_kind, scope, max_bytes):
        files = self._files
        assert files is not None
        if files.workspaces is None:
            raise StorageError("storage.materialization_unconfigured")
        # Directory-only preflight has no extraction and a bounded native owner.
        # Receiving bytes remain a separate session-admission responsibility.
        async with files.workspaces.acquire(AUDIOBOOK_PREPARATION_OVERHEAD) as probe:
            size = await run_in_fresh_process(
                audiobook_preparation_size,
                inputs,
                input_kind,
                max_bytes,
                timeout_seconds=_VALIDATION_TIMEOUT_SECONDS,
                max_rss_bytes=_AUDIOBOOK_VALIDATION_MAX_RSS_BYTES,
                workspace=probe,
            )
        if size.error_code:
            return None, AudiobookPackageValidationResult(error_code=size.error_code)
        workspace = await scope.enter_async_context(
            files.workspaces.acquire(size.max_bytes)
        )
        runner = self._audiobook_validation_runner
        kwargs = (
            {"workspace": workspace}
            if runner is _default_audiobook_validation_runner
            else {}
        )
        result = await runner(
            inputs,
            input_kind,
            "Audiobook",
            workspace.root,
            max_bytes,
            **kwargs,
        )
        return workspace.root, result

    async def _managed_audiobook_rebuild_needed(self, db, asset) -> bool:
        if self._files is None or asset.status != "ready":
            return False
        publication = (
            await db.execute(
                select(
                    ContentPublication.id, ContentPublication.build_fingerprint
                ).where(
                    ContentPublication.source_item_id == asset.source_item_id,
                    ContentPublication.state == "active",
                )
            )
        ).one_or_none()
        if (
            publication is None
            or publication.build_fingerprint
            != audiobook_import_build_fingerprint(asset.sha256)
        ):
            return True
        return bool(
            await db.scalar(
                select(ContentPublicationResource.object_id)
                .join(
                    ManagedObject,
                    ManagedObject.id == ContentPublicationResource.object_id,
                )
                .where(
                    ContentPublicationResource.publication_id == publication.id,
                    ManagedObject.state.not_in(("ready", "retired")),
                )
                .limit(1)
            )
        )

    async def _managed_audiobook_target(self, asset_id, session_id):
        return await self._managed_session_target(
            asset_id, session_id, content_kind="audiobook"
        )

    async def _managed_session_target(self, asset_id, session_id, *, content_kind):
        if content_kind not in {"audiobook", "comic"}:
            raise StorageError("storage.invalid_request")
        is_comic = content_kind == "comic"
        source_key_expected = (
            BUILTIN_VISUAL_READING_SOURCE_ID
            if is_comic
            else BUILTIN_AUDIOBOOK_SOURCE_ID
        )
        source_type = "visual-reading" if is_comic else "audiobook"
        item_type = "comic_book" if is_comic else "audiobook_book"
        fallback = "Comic" if is_comic else "Audiobook"
        capabilities = (
            build_comic_capabilities() if is_comic else _audiobook_mode_capabilities()
        )
        async with self._write_session() as db:
            snapshot = await db.get(ContentUploadAsset, asset_id)
            if snapshot is None:
                return None
            prior_item_id = snapshot.source_item_id
            item = (
                await lock_imported_item(db, prior_item_id)
                if prior_item_id is not None
                else None
            )
            asset = await self._lock_asset(db, asset_id)
            upload_session = await db.scalar(
                with_for_update_if_supported(
                    select(ContentUploadSession).where(
                        ContentUploadSession.id == session_id
                    ),
                    db,
                )
            )
            if (
                asset is None
                or asset.content_kind != content_kind
                or asset.status != "publishing"
                or asset.source_item_id != prior_item_id
                or not _matches_processing(asset, session_id)
                or upload_session is None
                or upload_session.status != "finalizing"
            ):
                return None
            expected_checksum = f"sha256:{asset.sha256}" if is_comic else asset.sha256
            if item is None:
                await db.execute(
                    insert_for_session(db, ContentSource)
                    .values(
                        source_id=source_key_expected,
                        source_type=source_type,
                        title=f"{fallback} Library",
                        status="active",
                        detail_json={"provider": "builtin_local"},
                    )
                    .on_conflict_do_nothing(index_elements=[ContentSource.source_id])
                )
                source_id = await db.scalar(
                    select(ContentSource.id).where(
                        ContentSource.source_id == source_key_expected
                    )
                )
                item = SourceItem(
                    source_db_id=source_id,
                    item_id=f"managed-{asset.id}",
                    title=fallback,
                    item_type=item_type,
                    status="processing",
                    checksum=expected_checksum,
                    size_bytes=asset.size_bytes,
                    capabilities_json=capabilities,
                    detail_json={"index_status": "pending"},
                )
                db.add(item)
                await db.flush()
                asset.source_item_id = item.id
            source_key = await db.scalar(
                select(ContentSource.source_id).where(
                    ContentSource.id == item.source_db_id
                )
            )
            if (
                item.item_type != item_type
                or item.checksum != expected_checksum
                or source_key != source_key_expected
            ):
                raise StorageError("storage.operation_conflict")
            # Existing targets were refreshed by a metadata-only lock. This
            # writer merges authoritative import metadata, so reload it here.
            item = await get_source_item_content(db, item.id)
            detail = dict(item.detail_json or {})
            target = _ManagedSessionTarget(
                item.id, item.item_id, detail.get("index_fingerprint")
            )
            item.detail_json = {
                **detail,
                "book_id": item.item_id,
                "storage_mode": "managed",
                "ingest_origin": "user_upload",
                "upload_asset_sha256": asset.sha256,
            }
            # Rebuild bytes against the same domain identity without hiding a
            # previous valid publication or changing anyone's private membership.
            if item.status != "active":
                item.status = "processing"
            await db.commit()
            return target

    async def _activate_managed_audiobook(
        self, asset_id, session_id, target, candidate
    ):
        return await self._activate_managed_session(
            asset_id, session_id, target, candidate
        )

    async def _activate_managed_session(self, asset_id, session_id, target, candidate):
        kind = candidate.spec.kind
        if kind not in {"audiobook", "comic"}:
            raise StorageError("storage.invalid_request")
        activate_index = (
            activate_managed_comic_index
            if kind == "comic"
            else activate_managed_audiobook_index
        )
        title = (
            candidate.manifest.metadata.title
            if kind == "comic"
            else candidate.manifest.title
        )
        async with self._write_session() as db:
            item = await lock_imported_item(db, target.item_db_id)
            asset = await self._lock_asset(db, asset_id)
            upload_session = await db.scalar(
                with_for_update_if_supported(
                    select(ContentUploadSession).where(
                        ContentUploadSession.id == session_id
                    ),
                    db,
                )
            )
            if (
                asset is None
                or asset.status != "publishing"
                or asset.source_item_id != item.id
                or asset.content_kind != kind
                or not _matches_processing(asset, session_id)
                or upload_session is None
                or upload_session.content_kind != kind
                or upload_session.status != "finalizing"
            ):
                return False
            await activate_index(
                db,
                item_id=item.id,
                candidate=candidate,
                expected_index_fingerprint=target.previous_index,
            )
            publication_id = await prepare_content_publication(
                db,
                item_id=item.id,
                operation_key=f"upload:{session_id}",
                spec=candidate.spec,
            )
            users = await self._include_pending(db, asset, item)
            await activate_content_publication(
                db, item_id=item.id, publication_id=publication_id, user_id=None
            )
            # Upload status has a compact title field; the domain publication
            # keeps its complete validated metadata independently.
            asset.status, asset.public_title = "ready", title[:200]
            asset.error_code, asset.error_retryable = None, False
            asset.storage_rel_path, asset.processing_started_at = None, None
            asset.updated_at = utc_now()
            upload_session.status = "linked"
            upload_session.error_code, upload_session.error_retryable = None, False
            upload_session.updated_at = utc_now()
            await db.commit()
        await _invalidate_content_users(users)
        return True

    async def _resume_pending_managed_audiobook(self, row):
        asset_id = str(row.id)
        session_id = str(row.processing_id or row.id)
        async with self._audiobook_work_lock(asset_id):
            if not await self._audiobook_generation_active(
                asset_id, session_id, content_kind=str(row.content_kind)
            ):
                return False
            async with open_async_session(self._session_factory) as db:
                owner_id = await db.scalar(
                    select(ContentUploadSession.id)
                    .join(
                        ContentUploadClaim,
                        ContentUploadClaim.id == ContentUploadSession.claim_id,
                    )
                    .where(
                        ContentUploadSession.id == session_id,
                        ContentUploadSession.status == "finalizing",
                        ContentUploadClaim.asset_id == asset_id,
                    )
                )
            if owner_id is not None:
                # Only the original received intent is resumable. The validator
                # rechecks durable input, never a scanned canonical directory.
                return self._schedule_session(str(owner_id))
            await self._mark_failed(
                asset_id,
                "content_upload.storage_failed",
                retryable=True,
                processing_id=session_id,
            )
            return False

    async def _claim_audiobook_package(
        self,
        *,
        session_id: str,
        user_id: str,
        fingerprint: str,
        size_bytes: int,
        title: str,
        original_name: str,
    ) -> _AudiobookClaimOutcome:
        return await self._claim_session_package(
            session_id=session_id,
            user_id=user_id,
            fingerprint=fingerprint,
            size_bytes=size_bytes,
            title=title,
            original_name=original_name,
            content_kind="audiobook",
            format_name="audiobook",
            media_type=_AUDIOBOOK_MEDIA_TYPE,
        )

    async def _claim_session_package(
        self,
        *,
        session_id,
        user_id,
        fingerprint,
        size_bytes,
        title,
        original_name,
        content_kind,
        format_name,
        media_type,
    ) -> _AudiobookClaimOutcome:
        """One accepted session owns publication; domains retain distinct identities."""
        candidate_asset_id = str(uuid4())
        for _attempt in range(3):
            async with self._write_session() as db:
                try:
                    upload_session = await db.get(ContentUploadSession, str(session_id))
                    if (
                        upload_session is None
                        or upload_session.status != "finalizing"
                        or upload_session.content_kind != content_kind
                    ):
                        raise self._session_not_found()
                    asset, item = await self._lock_identity_asset(
                        db,
                        kind=content_kind,
                        format_name=format_name,
                        fingerprint=fingerprint,
                    )
                    created_asset = asset is None
                    if asset is None:
                        asset = ContentUploadAsset(
                            id=candidate_asset_id,
                            sha256=fingerprint,
                            content_kind=content_kind,
                            format=format_name,
                            media_type=media_type,
                            size_bytes=int(size_bytes),
                            status="publishing",
                            processing_id=str(session_id),
                            public_title=title,
                            processing_started_at=utc_now(),
                        )
                        db.add(asset)
                        await db.flush()
                    elif asset.content_kind != content_kind:
                        await db.rollback()
                        raise ContentUploadModuleError(
                            code="content_upload.format_mismatch",
                            status_code=415,
                            safe_message="The uploaded package has a conflicting identity.",
                        )

                    if asset.status in {"removing", "removed"}:
                        removed_asset_id = asset.id
                        removed_status = asset.status
                        await db.rollback()
                        return _AudiobookClaimOutcome(
                            asset_id=removed_asset_id,
                            claim_id="",
                            asset_status=removed_status,
                            reused=True,
                            should_publish=False,
                        )

                    # Re-read after the canonical asset lock. A different
                    # service may already have accepted this very same session.
                    upload_session = await db.scalar(
                        with_for_update_if_supported(
                            select(ContentUploadSession)
                            .where(ContentUploadSession.id == str(session_id))
                            .execution_options(populate_existing=True),
                            db,
                        )
                    )
                    if (
                        upload_session is None
                        or upload_session.user_id != str(user_id)
                        or upload_session.status != "finalizing"
                    ):
                        raise self._session_not_found()
                    fresh_intake = upload_session.claim_id is None
                    if (
                        fresh_intake
                        and asset.processing_id != str(session_id)
                        and (
                            asset.status == "failed"
                            or await self._managed_audiobook_rebuild_needed(db, asset)
                        )
                    ):
                        asset.processing_id = str(session_id)
                        asset.status = "publishing"
                        asset.storage_rel_path = None
                        asset.public_title = title
                        asset.error_code = None
                        asset.error_retryable = False
                        asset.processing_started_at = utc_now()
                        asset.updated_at = utc_now()
                    elif (
                        asset.status == "publishing"
                        and asset.processing_id is None
                        and not fresh_intake
                    ):
                        # Resume an already accepted legacy intent, without
                        # inventing inclusion or allowing a new session to own it.
                        asset.processing_id = str(session_id)
                    should_publish = (
                        asset.status == "publishing"
                        and asset.processing_id == str(session_id)
                    )

                    claim = await db.scalar(
                        with_for_update_if_supported(
                            select(ContentUploadClaim)
                            .where(ContentUploadClaim.user_id == str(user_id))
                            .where(ContentUploadClaim.asset_id == asset.id),
                            db,
                        )
                    )
                    if claim is None:
                        claim = ContentUploadClaim(
                            asset_id=asset.id,
                            user_id=str(user_id),
                            original_filename=original_name,
                        )
                        db.add(claim)
                        await db.flush()
                    # Recovery of the same finalizing intake must not create a
                    # new inclusion after its earlier intent was consumed/removed.
                    if fresh_intake:
                        now = utc_now()
                        # Move the hold, don't take another one. A second session
                        # for a pending package joins the same canonical claim.
                        if (
                            not claim.inclusion_pending
                            or claim.quota_pending_month is None
                        ):
                            claim.quota_pending_month = upload_session.quota_month
                        claim.inclusion_pending = asset.status != "failed"
                        claim.updated_at = now
                        upload_session.claim_id = claim.id
                        upload_session.updated_at = now
                    elif upload_session.claim_id != claim.id:
                        raise self._session_not_found()
                    await self._include_ready_claim(db, asset, item, claim)
                    if self._files is not None and asset.status == "ready":
                        publication_id = await db.scalar(
                            select(ContentPublication.id).where(
                                ContentPublication.source_item_id == item.id,
                                ContentPublication.state == "active",
                            )
                        )
                        if publication_id is not None:
                            # Reattach retained bytes only to live entries. Never
                            # infer membership from this or historical claims.
                            await activate_content_publication(
                                db,
                                item_id=item.id,
                                publication_id=publication_id,
                                user_id=None,
                            )
                    if not should_publish and asset.status != "failed":
                        # A joiner has no remaining publication work. Link it in
                        # the same transaction as its accepted inclusion intent;
                        # a later private staging-cleanup error cannot turn that
                        # valid join into failure or affect the actual publisher.
                        upload_session.status = "linked"
                    await db.commit()
                    return _AudiobookClaimOutcome(
                        asset_id=asset.id,
                        claim_id=claim.id,
                        asset_status=asset.status,
                        reused=not created_asset,
                        should_publish=should_publish,
                        processing_id=asset.processing_id or asset.id,
                    )
                except (IntegrityError, _UploadIdentityChanged):
                    await db.rollback()
                    continue
        raise ContentUploadModuleError(
            code="content_upload.storage_failed",
            status_code=503,
            safe_message="The content upload could not be recorded. Try again.",
            retryable=True,
        )

    async def _begin_audiobook_indexing(
        self,
        *,
        session_id: str,
        asset_id: str,
        published: PublishedUpload,
        title: str,
    ) -> bool:
        async with self._write_session() as db:
            asset = await self._lock_asset(db, str(asset_id))
            upload_session = await db.scalar(
                with_for_update_if_supported(
                    select(ContentUploadSession).where(
                        ContentUploadSession.id == str(session_id)
                    ),
                    db,
                )
            )
            if (
                asset is None
                or upload_session is None
                or asset.status != "publishing"
                or not _matches_processing(asset, str(session_id))
                or upload_session.status != "finalizing"
            ):
                return False
            asset.status = "indexing"
            asset.storage_rel_path = published.storage_rel_path
            asset.public_title = title
            asset.media_type = _AUDIOBOOK_MEDIA_TYPE
            asset.format = "audiobook"
            asset.updated_at = utc_now()
            upload_session.status = "linked"
            upload_session.updated_at = utc_now()
            await db.commit()
            return True

    async def _link_session(self, session_id: str, claim_id: str) -> None:
        async with self._write_session() as db:
            upload_session = await db.scalar(
                with_for_update_if_supported(
                    select(ContentUploadSession).where(
                        ContentUploadSession.id == str(session_id)
                    ),
                    db,
                )
            )
            if (
                upload_session is None
                or upload_session.status != "finalizing"
                or upload_session.claim_id != str(claim_id)
            ):
                return
            upload_session.claim_id = str(claim_id)
            upload_session.status = "linked"
            upload_session.error_code = None
            upload_session.error_retryable = False
            upload_session.updated_at = utc_now()
            await db.commit()

    async def _resume_audiobook_indexing(
        self, asset_id: str, published: PublishedUpload, *, processing_id: str
    ) -> None:
        # Managed generations must resume their received session, never a scan.
        if self._files is not None:
            return
        # The session publisher or recovered asset task owns the audiobook work
        # lock through refresh, failure recording and filesystem teardown.
        started_at = time.monotonic()
        try:
            if not await self._audiobook_generation_active(
                asset_id, processing_id, statuses={"indexing"}
            ):
                return
            if await self._complete_audiobook_if_indexed(
                asset_id, processing_id=processing_id
            ):
                return
            if not await self._audiobook_generation_active(
                asset_id, processing_id, statuses={"indexing"}
            ):
                return
            await self._domain_adapters["audiobook"].refresh_index()
            if not await self._complete_audiobook_if_indexed(
                asset_id, processing_id=processing_id
            ):
                if not await self._audiobook_generation_active(
                    asset_id, processing_id, statuses={"indexing"}
                ):
                    return
                raise RuntimeError(
                    "managed audiobook did not produce a ready source item"
                )
            log_event(
                logger,
                "content.upload.index_completed",
                fields={
                    "content_kind": "audiobook",
                    "format": "audiobook",
                    "outcome": "succeeded",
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
                    "content_kind": "audiobook",
                    "format": "audiobook",
                    "outcome": "failed",
                    "error_code": "content_upload.index_failed",
                    "exception_class": type(exc).__name__,
                    "duration_ms": _duration_ms(started_at),
                },
            )
            await self._mark_failed(
                asset_id,
                "content_upload.index_failed",
                retryable=True,
                processing_id=processing_id,
            )
            await self._discard_failed_audiobook_publication(
                asset_id, published, processing_id=processing_id
            )

    async def _complete_audiobook_if_indexed(
        self, asset_id: str, *, processing_id: str
    ) -> bool:
        if self._files is not None:
            return False
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(ContentUploadAsset, str(asset_id))
            if (
                asset is None
                or asset.content_kind != "audiobook"
                or asset.status not in {"indexing", "ready"}
                or not _matches_processing(asset, processing_id)
            ):
                return False
            fingerprint = str(asset.sha256)
        published = await asyncio.to_thread(
            self._store.find_published_audiobook, asset_id=str(asset_id)
        )
        if published is None:
            return False
        try:
            manifest = await asyncio.to_thread(
                _read_managed_audiobook_manifest, published.file_path
            )
            if (
                manifest.get("asset_id") != str(asset_id)
                or manifest.get("book_id") != f"managed-{asset_id}"
                or manifest.get("fingerprint") != fingerprint
            ):
                return False
            expected_track_count = len(manifest["tracks"])
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            return False

        async with self._write_session() as db:
            asset = await db.get(ContentUploadAsset, str(asset_id))
            if (
                asset is None
                or asset.status not in {"indexing", "ready"}
                or not _matches_processing(asset, processing_id)
            ):
                return False
            source = await db.scalar(
                select(ContentSource).where(
                    ContentSource.source_id == BUILTIN_AUDIOBOOK_SOURCE_ID
                )
            )
            if source is None:
                return False
            item = await db.scalar(
                select(SourceItem)
                .where(SourceItem.source_db_id == source.id)
                .where(SourceItem.item_id == f"managed-{asset_id}")
            )
            if item is None:
                return False
            item = await lock_imported_item(db, item.id)
            asset = await self._lock_asset(db, str(asset_id))
            if (
                asset is None
                or asset.status not in {"indexing", "ready"}
                or not _matches_processing(asset, processing_id)
                or item.checksum != fingerprint
            ):
                return False
            if item.catalog_metadata_json.get("index_status") != "indexed":
                return False
            unit_count = int(
                await db.scalar(
                    select(func.count(SourceItemUnit.id)).where(
                        SourceItemUnit.source_item_id == item.id
                    )
                )
                or 0
            )
            if unit_count != expected_track_count:
                return False
            item.status = "active"
            item.updated_at = utc_now()
            await db.execute(
                update(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == item.id)
                .values(status="active", updated_at=utc_now())
            )
            asset.source_item_id = item.id
            asset.public_title = asset.public_title or item.title
            asset.status = "ready"
            asset.error_code = None
            asset.error_retryable = False
            asset.processing_started_at = None
            asset.updated_at = utc_now()
            users = await self._include_pending(db, asset, item)
            await db.commit()
        await _invalidate_content_users(users)
        return True

    async def _discard_failed_audiobook_publication(
        self,
        asset_id: str,
        published: PublishedUpload | None,
        *,
        processing_id: str,
    ) -> None:
        if self._files is not None:
            # Managed component scopes own receipt/reference cleanup, not the
            # scanner's quarantine tree (including recovery/stale callbacks).
            return
        # Called inside the App's serialized publication lane. A new claim may
        # replace SQL ownership while this thread drains, but its publication
        # cannot start until we release the lane. Late stale callbacks do nothing.
        if not await self._audiobook_generation_active(
            asset_id, processing_id, statuses={"failed"}
        ):
            return
        try:
            if published is None:
                published = await asyncio.to_thread(
                    self._store.find_published_audiobook, asset_id=asset_id
                )
            if published is None:
                return
            removed = await _run_blocking_to_completion(
                self._store.quarantine_removed_audiobook,
                published.storage_rel_path,
                asset_id=str(asset_id),
            )
            await _run_blocking_to_completion(self._store.delete_removed, removed)
        except ContentUploadStoreError:
            return

    async def _mark_session_failed(
        self, session_id: str, error_code: str, *, retryable: bool
    ) -> None:
        # Revalidation/recovery can fail before returning a new claim outcome.
        # Resolve only this session's current generation, never a shared Ready
        # asset or the generation that another accepted session now owns.
        async with open_async_session(self._session_factory) as db:
            asset_id = await db.scalar(
                select(ContentUploadAsset.id).where(
                    ContentUploadAsset.content_kind.in_(("audiobook", "comic")),
                    ContentUploadAsset.processing_id == str(session_id),
                    ContentUploadAsset.status.in_(_ACTIVE_ASSET_STATUSES),
                )
            )
        if asset_id is not None:
            await self._mark_failed(
                str(asset_id),
                error_code,
                retryable=retryable,
                processing_id=str(session_id),
            )
        async with self._write_session() as db:
            upload_session = await db.scalar(
                with_for_update_if_supported(
                    select(ContentUploadSession).where(
                        ContentUploadSession.id == str(session_id)
                    ),
                    db,
                )
            )
            if upload_session is None or upload_session.status not in {
                "receiving",
                "finalizing",
            }:
                return
            upload_session.status = "failed"
            upload_session.error_code = str(error_code)
            upload_session.error_retryable = bool(retryable)
            upload_session.updated_at = utc_now()
            await db.commit()

    async def _claim_received(
        self,
        *,
        user_id: str,
        candidate_asset_id: str,
        monthly_limit: int | None = None,
        sha256: str,
        size_bytes: int,
        format_name: str,
        original_filename: str,
    ) -> _ClaimOutcome:
        for _attempt in range(3):
            async with self._write_session() as db:
                try:
                    asset, item = await self._lock_identity_asset(
                        db,
                        kind="reading",
                        format_name=format_name,
                        fingerprint=sha256,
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
                            processing_id=candidate_asset_id,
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
                    claim.quota_pending_month = await reserve_month(
                        db,
                        user_id,
                        "reading",
                        monthly_limit,
                        claim=claim,
                        item_id=item.id if item is not None else None,
                    )
                    claim.inclusion_pending = True
                    claim.updated_at = utc_now()
                    retry_existing = not created_asset and (
                        asset.status == "failed"
                        or await self._managed_rebuild_needed(db, asset)
                    )
                    if retry_existing:
                        # This already-received, immutable staging token owns the
                        # new attempt. Never replace an earlier worker's path.
                        asset.processing_id = candidate_asset_id
                        asset.status = "queued"
                        asset.error_code = None
                        asset.error_retryable = False
                        asset.storage_rel_path = None
                        asset.processing_started_at = None
                        asset.updated_at = utc_now()
                    await self._include_ready_claim(db, asset, item, claim)
                    await db.commit()
                    return _ClaimOutcome(
                        asset_id=asset.id,
                        claim_id=claim.id,
                        asset_status=asset.status,
                        reused=not created_asset,
                        should_process=created_asset or retry_existing,
                        processing_id=asset.processing_id or asset.id,
                    )
                except (IntegrityError, _UploadIdentityChanged):
                    await db.rollback()
                    continue
        raise ContentUploadModuleError(
            code="content_upload.storage_failed",
            status_code=503,
            safe_message="The content upload could not be recorded. Try again.",
            retryable=True,
        )

    async def _managed_reading_target(self, asset_id, processing_id):
        async with self._write_session() as db:
            snapshot = await db.get(ContentUploadAsset, asset_id)
            if snapshot is None:
                return None
            item = (
                await lock_imported_item(db, snapshot.source_item_id)
                if snapshot.source_item_id
                else None
            )
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status != "validating"
                or not _matches_processing(asset, processing_id)
            ):
                return None
            if item is None:
                await db.execute(
                    insert_for_session(db, ContentSource)
                    .values(
                        source_id=BUILTIN_READING_SOURCE_ID,
                        source_type="reading",
                        title="Local Reading Library",
                        status="active",
                        detail_json={"provider": "builtin_local"},
                    )
                    .on_conflict_do_nothing(index_elements=[ContentSource.source_id])
                )
                source_id = await db.scalar(
                    select(ContentSource.id).where(
                        ContentSource.source_id == BUILTIN_READING_SOURCE_ID
                    )
                )
                item = SourceItem(
                    source_db_id=source_id,
                    item_id=f"managed-{asset.id}",
                    title="Document",
                    item_type="book",
                    status="processing",
                    checksum=f"sha256:{asset.sha256}",
                    size_bytes=asset.size_bytes,
                    capabilities_json={"reading": "native", "sentence_study": "native"},
                    detail_json={
                        "local_book_id": f"managed-{asset.id}",
                        "source_format": asset.format,
                        "ingest_origin": "user_upload",
                        "upload_asset_sha256": asset.sha256,
                        "storage_mode": "managed",
                        "index_status": "pending",
                    },
                )
                db.add(item)
                await db.flush()
                asset.source_item_id = item.id
            detail = item.catalog_metadata_json
            if (
                item.checksum != f"sha256:{asset.sha256}"
                or detail.get("source_format") != asset.format
            ):
                raise StorageError("storage.operation_conflict")
            target = _ReadingTarget(
                item.id,
                item.item_id,
                str(detail.get("indexed_epub_book_id") or item.item_id),
                str(
                    detail.get("epub_filename" if asset.format != "pdf" else "filename")
                    or f"{item.item_id}.{'pdf' if asset.format == 'pdf' else 'epub'}"
                ),
                asset.format,
                FileIdentity(sha256=asset.sha256, size_bytes=asset.size_bytes),
                item.active_epub_artifact_key,
                await db.scalar(
                    select(SourceItem.detail_json["index_fingerprint"]).where(
                        SourceItem.id == item.id
                    )
                ),
            )
            # A rebuild does not hide an existing valid publication while native
            # or provider work is running. Stable IDs/learning stay untouched.
            if item.status != "active":
                item.status = "processing"
            await db.commit()
            return target

    async def _activate_managed_reading(
        self, asset_id, processing_id, target, candidate, title, *, author: str | None
    ):
        async with self._write_session() as db:
            item = await lock_imported_item(db, target.item_db_id)
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status != "publishing"
                or asset.source_item_id != item.id
                or not _matches_processing(asset, processing_id)
            ):
                return False
            if candidate.spec.kind == "pdf":
                await activate_managed_pdf_index(
                    db,
                    item_id=item.id,
                    candidate=candidate,
                    expected_index_fingerprint=target.previous_index,
                )
            else:
                await activate_managed_epub_index(
                    db,
                    item_id=item.id,
                    candidate=candidate.index,
                    expected_artifact_key=target.previous_artifact,
                    expected_source_checksum=f"sha256:{target.identity.sha256}",
                    build_fingerprint=candidate.spec.build_fingerprint,
                    cover_variants=candidate.cover_variants,
                    has_cover=candidate.has_cover,
                )
            # Index/publication admission may refresh this same ORM row with
            # payloads deferred. Only this metadata merge needs the full state.
            item = await get_source_item_content(db, item.id)
            item.title = title
            detail = {**(item.detail_json or {}), "storage_mode": "managed"}
            if author:
                detail["author"] = author
            item.detail_json = detail
            # The publication owner refreshes the locked item with
            # populate_existing. Preserve these validated metadata writes before
            # that read in our autoflush=False sessions, within the same TX.
            await db.flush()
            publication_id = await prepare_content_publication(
                db,
                item_id=item.id,
                operation_key=f"upload:{processing_id}",
                spec=candidate.spec,
            )
            users = await self._include_pending(db, asset, item)
            await activate_content_publication(
                db, item_id=item.id, publication_id=publication_id, user_id=None
            )
            asset.status, asset.public_title = "ready", title
            asset.error_code, asset.error_retryable = None, False
            asset.storage_rel_path, asset.processing_started_at = None, None
            asset.updated_at = utc_now()
            await db.commit()
        await _invalidate_content_users(users)
        return True

    async def _process_managed_reading(self, asset_id: str, processing_id: str) -> None:
        files = self._files
        assert files is not None
        path = self._store.staged_path(processing_id)
        interrupted = False
        try:
            target = await self._managed_reading_target(asset_id, processing_id)
            if target is None:
                return
            await self._reserve_intake(
                processing_id, target.identity.size_bytes, received=True
            )
            if files.workspaces is None:
                raise StorageError("storage.materialization_unconfigured")

            async def retain_failure(report):
                await self._mark_failed(
                    asset_id,
                    "content_upload.storage_failed",
                    retryable=True,
                    processing_id=processing_id,
                    parse_report=report,
                )

            async with (
                files.workspaces.acquire(READING_PREPARATION_BYTES) as workspace,
                capture_failed_parse_report(files, workspace.root, retain_failure),
            ):
                result = await run_in_fresh_process(
                    partial(
                        prepare_reading_generation,
                        identity=target.identity,
                        format_name=target.format_name,
                        item_id=target.item_id,
                        epub_item_id=target.epub_item_id,
                        filename=target.filename,
                        converter_binary=self._config.EBOOK_CONVERT_BINARY,
                        converter_timeout=self._config.EBOOK_CONVERT_TIMEOUT_SECONDS,
                    ),
                    path,
                    workspace.root,
                    timeout_seconds=max(
                        _VALIDATION_TIMEOUT_SECONDS,
                        self._config.EBOOK_CONVERT_TIMEOUT_SECONDS + 120,
                    ),
                    max_rss_bytes=_VALIDATION_MAX_RSS_BYTES,
                    workspace=workspace,
                )
                if result.error_code:
                    async with prepared_parse_report(files, workspace.root) as report:
                        await self._mark_failed(
                            asset_id,
                            result.error_code,
                            retryable=result.retryable,
                            processing_id=processing_id,
                            parse_report=report,
                        )
                    return
                if not await self._set_asset_status(
                    asset_id, "publishing", processing_id=processing_id
                ):
                    return
                original = workspace.root / f"original.{target.format_name}"
                output = workspace.root / "candidate"
                if target.format_name == "pdf":
                    publication = publish_pdf_candidate(
                        files,
                        self._session_factory,
                        operation_key=f"upload:{processing_id}",
                        source=original,
                        output_dir=output,
                        summary=result.summary,
                    )
                else:
                    publication = publish_epub_candidate(
                        files,
                        self._session_factory,
                        operation_key=f"upload:{processing_id}",
                        original_path=original,
                        original_identity=target.identity,
                        original_media_type=upload_media_type(target.format_name),
                        render_path=original
                        if target.format_name == "epub"
                        else workspace.root / "render.epub",
                        output_dir=output,
                    )
                async with publication as candidate:
                    await self._activate_managed_reading(
                        asset_id,
                        processing_id,
                        target,
                        candidate,
                        result.title,
                        author=result.author,
                    )
        except asyncio.CancelledError:
            # Shutdown has stopped/drained native and provider owners. Preserve
            # this received intent for restart, never invent a new operation.
            interrupted = True
            raise
        except Exception as exc:
            code = "content_upload.storage_failed"
            if (
                isinstance(exc, StorageError)
                and exc.code == "storage.capacity_exhausted"
            ) or (
                isinstance(exc, FreshProcessLimitError)
                and exc.limit_kind in {"disk", "free_disk"}
            ):
                code = "content_upload.insufficient_storage"
            log_event(
                logger,
                "content.upload.processing_failed",
                level=logging.WARNING,
                fields={"exception_class": type(exc).__name__, "error_code": code},
            )
            await self._mark_failed(
                asset_id, code, retryable=True, processing_id=processing_id
            )
        finally:
            if not interrupted:
                await self._delete_intake(path)

    async def _process_asset(
        self, asset_id: str, *, processing_id: str | None = None
    ) -> None:
        owned = await self._begin_validation(asset_id, processing_id=processing_id)
        if owned is None:
            return
        original_filename, processing_id = owned
        if self._files is not None:
            await self._process_managed_reading(asset_id, processing_id)
            return
        staged_path = self._store.staged_path(processing_id)
        phase = "validation"
        published: PublishedUpload | None = None
        try:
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
                    processing_id=processing_id,
                )
                return

            phase = "publication"
            if not await self._set_asset_status(
                asset_id, "publishing", processing_id=processing_id
            ):
                await _run_blocking_to_completion(
                    self._store.delete_staged, staged_path
                )
                return
            asset_identity = await self._load_asset_identity(
                asset_id, processing_id=processing_id
            )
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
                processing_id=processing_id,
            ):
                return

            phase = "indexing"
            await self._resume_indexing(
                asset_id,
                published,
                format_name=result.document.format,
                processing_id=processing_id,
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
            await self._discard_failed_publication(
                asset_id, published, processing_id=processing_id
            )
            await self._mark_failed(
                asset_id,
                "content_upload.insufficient_storage",
                retryable=True,
                processing_id=processing_id,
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
            await self._discard_failed_publication(
                asset_id, published, processing_id=processing_id
            )
            await self._mark_failed(
                asset_id,
                "content_upload.storage_failed",
                retryable=True,
                processing_id=processing_id,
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
            await self._discard_failed_publication(
                asset_id, published, processing_id=processing_id
            )
            if phase == "publication" and published is None:
                asset_identity = await self._load_asset_identity(
                    asset_id, processing_id=processing_id
                )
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
            await self._mark_failed(
                asset_id, code, retryable=True, processing_id=processing_id
            )

    async def _resume_indexing(
        self,
        asset_id: str,
        published: PublishedUpload,
        *,
        format_name: str,
        processing_id: str | None = None,
    ) -> None:
        if (
            processing_id is not None
            and await self._load_asset_identity(asset_id, processing_id=processing_id)
            is None
        ):
            return
        started_at = time.monotonic()
        try:
            if await self._complete_if_indexed(asset_id, processing_id=processing_id):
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
            await self._domain_adapters["reading"].refresh_index()
            if not await self._complete_if_indexed(
                asset_id, processing_id=processing_id
            ):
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
            await self._discard_failed_publication(
                asset_id, published, processing_id=processing_id
            )
            await self._mark_failed(
                asset_id,
                "content_upload.index_failed",
                retryable=True,
                processing_id=processing_id,
            )

    async def _begin_validation(
        self, asset_id: str, *, processing_id: str | None = None
    ) -> tuple[str, str] | None:
        async with self._write_session() as db:
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status != "queued"
                or not _matches_processing(asset, processing_id)
            ):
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
            return claim.original_filename, asset.processing_id or asset.id

    async def _set_asset_status(
        self, asset_id: str, status: str, *, processing_id: str | None = None
    ) -> bool:
        async with self._write_session() as db:
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status in {"ready", "failed", "removing", "removed"}
                or not _matches_processing(asset, processing_id)
            ):
                return False
            asset.status = status
            asset.updated_at = utc_now()
            await db.commit()
            return True

    async def _load_asset_identity(
        self, asset_id: str, *, processing_id: str | None = None
    ) -> tuple[str, str] | None:
        async with open_async_session(self._session_factory) as db:
            statement = (
                select(ContentUploadAsset.sha256, ContentUploadAsset.format)
                .where(ContentUploadAsset.id == asset_id)
                .where(ContentUploadAsset.status.not_in(("removing", "removed")))
            )
            if processing_id is not None:
                statement = statement.where(
                    func.coalesce(
                        ContentUploadAsset.processing_id, ContentUploadAsset.id
                    )
                    == processing_id
                )
            row = (await db.execute(statement)).one_or_none()
        return (str(row[0]), str(row[1])) if row is not None else None

    async def _begin_indexing(
        self,
        asset_id: str,
        *,
        published: PublishedUpload,
        title: str,
        media_type: str,
        format_name: str,
        processing_id: str | None = None,
    ) -> bool:
        async with self._write_session() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None:
                return False
            item = await self._find_managed_source_item(db, asset)
            if item is not None:
                item = await lock_imported_item(db, item.id)
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status != "publishing"
                or not _matches_processing(asset, processing_id)
            ):
                return False
            asset.status = "indexing"
            asset.storage_rel_path = published.storage_rel_path
            asset.public_title = title
            asset.media_type = media_type
            asset.format = format_name
            asset.updated_at = utc_now()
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
        *,
        processing_id: str | None = None,
    ) -> bool:
        async with self._write_session() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None:
                return False
            item = await self._find_managed_source_item(db, asset)
            if item is not None:
                item = await lock_imported_item(db, item.id)
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status not in _ACTIVE_ASSET_STATUSES
                or not _matches_processing(asset, processing_id)
            ):
                return False
            asset.status = "indexing"
            asset.storage_rel_path = published.storage_rel_path
            asset.processing_started_at = utc_now()
            asset.updated_at = utc_now()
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
        candidates = (
            await db.execute(
                select(
                    SourceItem,
                    SourceItem.detail_json["library_rel_path"].label(
                        "library_rel_path"
                    ),
                )
                .where(SourceItem.source_db_id == source.id)
                .where(SourceItem.checksum == f"sha256:{asset.sha256}")
            )
        ).all()
        expected_suffix = (
            f"managed-uploads/{asset.sha256[:2]}/{asset.sha256}/content.{asset.format}"
        )
        for candidate, library_rel_path in candidates:
            relative_path = str(library_rel_path or "").replace("\\", "/")
            if relative_path.endswith(expected_suffix):
                return candidate
        return None

    async def _find_audiobook_source_item(
        self,
        db: AsyncSession,
        asset: ContentUploadAsset,
    ) -> SourceItem | None:
        source = await db.scalar(
            select(ContentSource).where(
                ContentSource.source_id == BUILTIN_AUDIOBOOK_SOURCE_ID
            )
        )
        if source is None:
            return None
        return await db.scalar(
            select(SourceItem)
            .where(SourceItem.source_db_id == source.id)
            .where(SourceItem.item_id == f"managed-{asset.id}")
        )

    async def _find_source_item_for_asset(
        self,
        db: AsyncSession,
        asset: ContentUploadAsset,
    ) -> SourceItem | None:
        if asset.content_kind == "audiobook":
            return await self._find_audiobook_source_item(db, asset)
        if asset.content_kind == "comic":
            return await db.scalar(
                select(SourceItem)
                .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                .where(
                    ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID,
                    SourceItem.item_id == f"managed-{asset.id}",
                    SourceItem.item_type == "comic_book",
                )
            )
        return await self._find_managed_source_item(db, asset)

    async def _complete_if_indexed(
        self, asset_id: str, *, processing_id: str | None = None
    ) -> bool:
        async with self._write_session() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if (
                asset is None
                or asset.status in {"removing", "removed", "failed"}
                or not _matches_processing(asset, processing_id)
            ):
                return False
            item = await self._find_managed_source_item(db, asset)
            if item is None:
                return False
            item = await lock_imported_item(db, item.id)
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status in {"removing", "removed", "failed"}
                or not _matches_processing(asset, processing_id)
            ):
                return False
            if item.catalog_metadata_json.get("index_status") != "indexed":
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
            if asset.format == "pdf":
                indexed_revision = await db.scalar(
                    select(SourceItem.detail_json["indexed_pdf_revision"]).where(
                        SourceItem.id == item.id
                    )
                )
                if str(indexed_revision or "").lower() != f"sha256:{asset.sha256}":
                    return False

            item.status = "active"
            item.updated_at = utc_now()
            asset.source_item_id = item.id
            asset.public_title = asset.public_title or item.title
            asset.status = "ready"
            asset.error_code = None
            asset.error_retryable = False
            asset.processing_started_at = None
            asset.updated_at = utc_now()
            users = await self._include_pending(db, asset, item)
            await db.commit()
        # Live membership is part of every shelf/summary cache key, so there is
        # no stale-permission window between this commit and local invalidation.
        await _invalidate_content_users(users)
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
        self,
        asset_id: str,
        published: PublishedUpload | None,
        *,
        processing_id: str | None = None,
    ) -> None:
        if published is None:
            staged = self._store.staged_path(processing_id or asset_id)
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
                else await self._find_source_item_for_asset(db, asset)
            )
            if item is not None:
                item.status = "inactive"
                item.updated_at = utc_now()
                asset.source_item_id = item.id
            await db.execute(
                update(ContentUploadClaim)
                .where(
                    ContentUploadClaim.asset_id == asset_id,
                )
                .values(inclusion_pending=False, quota_pending_month=None)
            )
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
            content_kind = str(asset.content_kind)
            processing_id = str(asset.processing_id or asset.id)
            if content_kind == "audiobook":
                published = self._store.find_published_audiobook(asset_id=asset_id)
                storage_rel_path = asset.storage_rel_path or (
                    published.storage_rel_path if published is not None else None
                )
            else:
                storage_rel_path = asset.storage_rel_path or (
                    self._store.expected_storage_rel_path(
                        sha256=asset.sha256,
                        format_name=asset.format,
                    )
                )

        if content_kind == "reading":
            staged = self._store.staged_path(processing_id)
            if staged.exists():
                await _run_blocking_to_completion(self._store.delete_staged, staged)
        if storage_rel_path is None:
            removed = None
        elif content_kind == "audiobook":
            removed = await _run_blocking_to_completion(
                self._store.quarantine_removed_audiobook,
                storage_rel_path,
                asset_id=asset_id,
            )
        else:
            removed = await _run_blocking_to_completion(
                self._store.quarantine_removed,
                storage_rel_path,
                asset_id=asset_id,
            )
        if removed is None:
            candidate = self._store.quarantined_path(asset_id)
            removed = candidate if candidate.exists() else None

        try:
            await self._domain_adapters[content_kind].refresh_index()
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
                else await self._find_source_item_for_asset(db, asset)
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
        self,
        asset_id: str,
        error_code: str,
        *,
        retryable: bool,
        processing_id: str | None = None,
        parse_report: dict | None = None,
    ) -> None:
        async with self._write_session() as db:
            asset = await db.get(ContentUploadAsset, asset_id)
            if asset is None:
                return
            item = (
                await db.get(SourceItem, asset.source_item_id)
                if asset.source_item_id is not None
                else await self._find_source_item_for_asset(db, asset)
            )
            if item is not None:
                item = await lock_imported_item(db, item.id)
            asset = await self._lock_asset(db, asset_id)
            if (
                asset is None
                or asset.status in {"ready", "removing", "removed"}
                or not _matches_processing(asset, processing_id)
            ):
                return
            if item is not None:
                active_publication = (
                    await db.scalar(
                        select(ContentPublication.id).where(
                            ContentPublication.source_item_id == item.id,
                            ContentPublication.state == "active",
                        )
                    )
                    if self._files is not None
                    else None
                )
                if isinstance(parse_report, dict) and processing_id is not None:
                    item = await get_source_item_content(db, item.id)
                    from app.services.content.reading.epub_parse_reports import (
                        attach_parse_report,
                    )

                    candidate = {
                        "status": "failed",
                        "updated_at": utc_now().isoformat(),
                        "failure_code": error_code,
                        "parse_quality_status": parse_report.get("quality_status"),
                    }
                    await attach_parse_report(
                        db,
                        item,
                        candidate,
                        parse_report,
                        candidate=True,
                        operation_key=f"upload:{processing_id}",
                    )
                    item.detail_json = {
                        **(item.detail_json or {}),
                        "epub_artifact_candidate": candidate,
                    }
                if active_publication is None:
                    item.status = "failed"
                item.updated_at = utc_now()
                asset.source_item_id = item.id
            await db.execute(
                update(ContentUploadClaim)
                .where(
                    ContentUploadClaim.asset_id == asset_id,
                )
                .values(inclusion_pending=False, quota_pending_month=None)
            )
            asset.status = "failed"
            asset.storage_rel_path = None
            asset.error_code = error_code
            asset.error_retryable = bool(retryable)
            asset.processing_started_at = None
            asset.updated_at = utc_now()
            await db.commit()

    async def _expire_overdue_sessions(
        self, *, user_id: str | None = None, session_id: str | None = None
    ) -> int:
        async with open_async_session(self._session_factory) as db:
            stmt = (
                select(ContentUploadSession.id)
                .where(ContentUploadSession.status == "receiving")
                .where(ContentUploadSession.expires_at <= utc_now())
            )
            if user_id is not None:
                stmt = stmt.where(ContentUploadSession.user_id == str(user_id))
            if session_id is not None:
                stmt = stmt.where(ContentUploadSession.id == str(session_id))
            candidates = list(await db.scalars(stmt))
        expired = 0
        for candidate in candidates:
            lock = (
                resource_lock("upload-session", str(candidate))
                if current_deployment() is not None
                else self._session_mutation_locks.setdefault(
                    str(candidate), asyncio.Lock()
                )
            )
            async with lock:
                async with self._write_session() as db:
                    upload_session = await db.scalar(
                        with_for_update_if_supported(
                            select(ContentUploadSession).where(
                                ContentUploadSession.id == candidate
                            ),
                            db,
                        )
                    )
                    # A chunk/completion may have won while expiry waited. Never
                    # delete its input based on the earlier candidate snapshot.
                    if upload_session is None or not self._session_has_expired(
                        upload_session
                    ):
                        continue
                    upload_session.status = "expired"
                    upload_session.error_code = "content_upload.session_expired"
                    upload_session.error_retryable = False
                    upload_session.updated_at = utc_now()
                    await db.commit()
                await self._delete_session_intake(str(candidate))
                expired += 1
        return expired

    @staticmethod
    def _session_not_found() -> ContentUploadModuleError:
        return ContentUploadModuleError(
            code="content_upload.session_not_found",
            status_code=404,
            safe_message="Upload session not found.",
        )

    @staticmethod
    def _session_has_expired(upload_session: ContentUploadSession) -> bool:
        expires_at = ensure_utc_datetime(upload_session.expires_at)
        return bool(
            upload_session.status == "receiving"
            and expires_at is not None
            and expires_at <= utc_now()
        )

    async def _get_session_projection(
        self, *, user_id: str, session_id: str
    ) -> _SessionProjection | None:
        async with open_async_session(self._session_factory) as db:
            upload_session = await db.scalar(
                select(ContentUploadSession)
                .options(selectinload(ContentUploadSession.files))
                .where(ContentUploadSession.id == str(session_id))
                .where(ContentUploadSession.user_id == str(user_id))
            )
            if upload_session is None:
                return None
            upload = None
            if upload_session.claim_id:
                upload = await self._load_projection(
                    db,
                    upload_id=upload_session.claim_id,
                    user_id=str(user_id),
                    allow_any_claim=False,
                )
            return _SessionProjection(
                session=upload_session,
                files=tuple(upload_session.files),
                upload=upload,
            )

    async def _get_session_projection_by_id(
        self, session_id: str
    ) -> _SessionProjection | None:
        async with open_async_session(self._session_factory) as db:
            upload_session = await db.scalar(
                select(ContentUploadSession)
                .options(selectinload(ContentUploadSession.files))
                .where(ContentUploadSession.id == str(session_id))
            )
            if upload_session is None:
                return None
            upload = None
            if upload_session.claim_id:
                claim = await db.get(ContentUploadClaim, upload_session.claim_id)
                if claim is not None:
                    upload = await self._load_projection(
                        db,
                        upload_id=claim.id,
                        user_id=claim.user_id,
                        allow_any_claim=True,
                    )
            return _SessionProjection(
                session=upload_session,
                files=tuple(upload_session.files),
                upload=upload,
            )

    def _to_session_response(
        self, projection: _SessionProjection
    ) -> ContentUploadSessionResponse:
        upload_session = projection.session
        error = (
            ContentUploadError(
                code=upload_session.error_code,
                retryable=upload_session.error_retryable,
            )
            if upload_session.error_code
            else None
        )
        return ContentUploadSessionResponse(
            session_id=upload_session.id,
            content_kind=upload_session.content_kind,
            input_kind=upload_session.input_kind,
            name=upload_session.original_name,
            status=upload_session.status,
            total_size_bytes=int(upload_session.total_size_bytes),
            received_size_bytes=int(upload_session.received_size_bytes),
            file_count=int(upload_session.file_count),
            files=[
                ContentUploadSessionFileResponse(
                    file_id=item.id,
                    ordinal=int(item.ordinal),
                    relative_path=item.relative_path,
                    size_bytes=int(item.size_bytes),
                    received_size_bytes=int(item.received_size_bytes),
                )
                for item in sorted(projection.files, key=lambda value: value.ordinal)
            ],
            max_chunk_bytes=_CONTENT_UPLOAD_MAX_CHUNK_BYTES,
            expires_at=upload_session.expires_at,
            upload=(
                self._to_response(projection.upload)
                if projection.upload is not None
                else None
            ),
            error=error,
            created_at=upload_session.created_at,
            updated_at=upload_session.updated_at,
        )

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
            content_kind=asset.content_kind,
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


def build_content_upload_module(
    session_factory: AsyncSessionFactory,
    *,
    config: Settings = settings,
    managed_files: ManagedFiles | None = None,
    policies: Policies | None = None,
) -> ContentUploadModule:
    """Construct once in the App runtime's worker, never per HTTP request."""
    from app.services.content.core.resource_paths import ContentResourcePaths

    return ContentUploadModule(
        session_factory=session_factory,
        store=FilesystemContentUploadStore(
            ContentResourcePaths.from_root(config.content_root)
        ),
        config=config,
        policies=policies,
        managed_files=managed_files,
    )
