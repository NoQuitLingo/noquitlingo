"""Durable task visibility around the existing bounded background executor."""

import asyncio
from contextlib import suppress
from dataclasses import dataclass
from datetime import timedelta
import logging
from pathlib import Path
from collections.abc import Awaitable, Callable

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import AsyncSessionFactory
from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_orm import AudiobookTranscriptionJob as Job
from app.models.content.audiobook_schemas import AudiobookTranscriptionJobResponse
from app.services.content.audiobook.audiobook_access import (
    lock_local_audiobook_publication,
    require_local_audiobook_access,
)
from app.services.content.audiobook.audiobook_subtitles import (
    AudiobookContentChangedError,
    AudiobookTranscriptionTarget,
    publish_subtitles,
    stage_subtitles,
)
from app.services.content.audiobook.audiobook_transcription_policy import LEASE_SECONDS
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError, log_event
from app.services.core.storage_work import drain_task
from app.services.transcription import AudioInput, BaseTranscriptionEngine
from app.services.transcription.job_limiter import BoundedJobLimiter, JobReservation

logger = logging.getLogger(__name__)
ACTIVE = ("queued", "running")
HEARTBEAT_SECONDS = 20


class AudiobookTranscriptionBusy(Exception):
    pass


class TranscriptionLeaseLost(Exception):
    pass


class AudiobookAccessRemoved(Exception):
    pass


def format_timestamp(seconds: float) -> str:
    whole_seconds = int(seconds)
    milliseconds = int((seconds - whole_seconds) * 1000)
    hours = whole_seconds // 3600
    minutes = (whole_seconds % 3600) // 60
    secs = whole_seconds % 60
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{milliseconds:03d}"


def segments_to_srt(segments: list) -> str:
    parts = []
    for i, segment in enumerate(segments, 1):
        if isinstance(segment, dict):
            start, end, text = (
                segment.get(key, fallback)
                for key, fallback in (
                    ("start_time", 0.0),
                    ("end_time", 0.0),
                    ("text", ""),
                )
            )
        else:
            start, end, text = segment.start_time, segment.end_time, segment.text
        parts.extend(
            (
                str(i),
                f"{format_timestamp(start)} --> {format_timestamp(end)}",
                f"{text}\n",
            )
        )
    return "\n".join(parts)


async def transcribe_in_thread(
    engine: BaseTranscriptionEngine, audio: AudioInput
) -> str:
    """Retain admission and temporary input until an in-flight worker exits."""

    def transcribe() -> str:
        from app.services.usage.media import metered_transcribe_sync

        return segments_to_srt(metered_transcribe_sync(engine, audio).segments)

    worker = asyncio.create_task(run_in_threadpool(transcribe))
    try:
        return await asyncio.shield(worker)
    except asyncio.CancelledError:
        with suppress(Exception):
            await worker
        raise


@dataclass(frozen=True)
class AcceptedTranscription:
    job: AudiobookTranscriptionJobResponse | None
    # Only a newly admitted job owns a reservation and needs scheduling.
    reservation: JobReservation | None


class AudiobookTranscriptionService:
    def __init__(
        self, session_factory: AsyncSessionFactory, limiter: BoundedJobLimiter
    ):
        self.session_factory = session_factory
        self.limiter = limiter

    async def latest(
        self,
        resource_key: str,
        *,
        user_id: str | None = None,
        book_id: str | None = None,
        track_id: str | None = None,
        media_revision: str | None = None,
    ) -> AudiobookTranscriptionJobResponse | None:
        from app.services.core.deployment_runtime import current

        deployment = current()
        allow_expiry = deployment is None or not deployment.peers()
        async with self.session_factory() as session:
            now = utc_now()
            await session.execute(
                update(Job)
                .where(
                    Job.resource_key == resource_key,
                    Job.status.in_(ACTIVE),
                    Job.updated_at < now - timedelta(seconds=LEASE_SECONDS),
                    allow_expiry,
                )
                .values(
                    status="failed",
                    error_code="interrupted",
                    updated_at=now,
                    completed_at=now,
                )
            )
            statement = select(Job).where(Job.resource_key == resource_key)
            if user_id is not None:
                statement = statement.where(Job.user_id == user_id)
            if book_id is not None:
                statement = statement.where(Job.book_id == book_id)
            if track_id is not None:
                statement = statement.where(Job.track_id == track_id)
            if media_revision is not None:
                statement = statement.where(Job.media_revision == media_revision)
            job = await session.scalar(
                statement.order_by(Job.created_at.desc(), Job.id.desc()).limit(1)
            )
            result = (
                AudiobookTranscriptionJobResponse.model_validate(job) if job else None
            )
            await session.commit()
            return result

    async def accept(
        self, target: AudiobookTranscriptionTarget, user_id: str
    ) -> AcceptedTranscription:
        return await self.accept_identity(
            resource_key=target.resource_key,
            user_id=user_id,
            book_id=target.book_id,
            track_index=target.track_index,
        )

    async def accept_identity(
        self,
        *,
        resource_key: str,
        user_id: str,
        book_id: str,
        track_index: int,
        track_id: str | None = None,
        media_revision: str | None = None,
        source_kind: str = "local",
    ) -> AcceptedTranscription:
        # A shared physical job may block another chapter's request, but must
        # never be presented as that chapter/account's own accepted work.
        scope = (
            {"book_id": book_id, "track_id": track_id, "media_revision": media_revision}
            if source_kind in {"managed", "rss"}
            else {}
        )
        existing = await self.latest(resource_key, user_id=user_id, **scope)
        if existing and existing.status in ACTIVE:
            return AcceptedTranscription(existing, None)
        async with self.session_factory() as session:
            shared_active = await session.scalar(
                select(Job.id).where(
                    Job.resource_key == resource_key,
                    Job.status.in_(ACTIVE),
                )
            )
        if shared_active is not None:
            return AcceptedTranscription(None, None)
        reservation = self.limiter.try_reserve()
        if reservation is None:
            raise AudiobookTranscriptionBusy
        try:
            async with self.session_factory() as session:
                job = Job(
                    user_id=user_id,
                    book_id=book_id,
                    track_index=track_index,
                    track_id=track_id,
                    media_revision=media_revision,
                    source_kind=source_kind,
                    resource_key=resource_key,
                )
                session.add(job)
                await session.flush()
                response = AudiobookTranscriptionJobResponse.model_validate(job)
                # Retain recent terminal diagnostics, not an unbounded task history.
                await session.execute(
                    delete(Job).where(
                        Job.resource_key == resource_key,
                        Job.status.not_in(ACTIVE),
                        Job.updated_at < utc_now() - timedelta(days=7),
                    )
                )
                await session.commit()
            return AcceptedTranscription(response, reservation)
        except IntegrityError:
            await reservation.release()
            # A different worker won the unique physical-resource admission race.
            existing = await self.latest(resource_key, user_id=user_id, **scope)
            if existing and existing.status in ACTIVE:
                return AcceptedTranscription(existing, None)
            async with self.session_factory() as session:
                shared_active = await session.scalar(
                    select(Job.id).where(
                        Job.resource_key == resource_key,
                        Job.status.in_(ACTIVE),
                    )
                )
            if shared_active is not None:
                return AcceptedTranscription(None, None)
            raise
        except BaseException:
            await reservation.release()
            raise

    async def _touch(self, job_id: str, *, start: bool = False) -> None:
        # A canceled aiosqlite checkout can leave an initializing worker outside
        # pool disposal. Own the ENTIRE short session, including connect hooks and
        # exit, until it drains; an awaited canceled coroutine is not worker drain.
        task = asyncio.create_task(self._touch_owned(job_id, start=start))
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                # A late connection/lease error is consumed; the initiating
                # cancellation remains authoritative and terminalization follows.
                pass
            raise

    async def _touch_owned(self, job_id: str, *, start: bool = False) -> None:
        now = utc_now()
        async with self.session_factory() as session:
            result = await session.execute(
                update(Job)
                .where(
                    Job.id == job_id,
                    Job.status.in_(("queued",) if start else ACTIVE),
                    Job.updated_at >= now - timedelta(seconds=LEASE_SECONDS),
                )
                .values(**({"status": "running"} if start else {}), updated_at=now)
            )
            if result.rowcount != 1:
                raise TranscriptionLeaseLost
            await session.commit()

    async def _fail(self, job_id: str, code: str) -> None:
        async with self.session_factory() as session:
            now = utc_now()
            await session.execute(
                update(Job)
                .where(Job.id == job_id, Job.status.in_(ACTIVE))
                .values(
                    status="failed", error_code=code, updated_at=now, completed_at=now
                )
            )
            await session.commit()

    async def _local_job_account(self, session, job_id, target) -> str:
        owner = (
            await session.execute(
                select(
                    Job.user_id,
                    Job.book_id,
                    Job.track_index,
                    Job.resource_key,
                    Job.source_kind,
                ).where(Job.id == job_id)
            )
        ).one_or_none()
        if (
            owner is None
            or owner.source_kind != "local"
            or (owner.book_id, owner.track_index, owner.resource_key)
            != (target.book_id, target.track_index, target.resource_key)
        ):
            raise TranscriptionLeaseLost
        return owner.user_id

    async def _publish(
        self, job_id: str, target: AudiobookTranscriptionTarget, staged: Path
    ) -> None:
        async with self.session_factory() as session:
            if session.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(session)
            # Read attribution without a job lock, then use the common item-first
            # lock order. A queued job/old claim is never an access grant.
            user_id = await self._local_job_account(session, job_id, target)
            try:
                await lock_local_audiobook_publication(
                    session,
                    user_id=user_id,
                    book_id=target.book_id,
                    track_index=target.track_index,
                )
            except FileNotFoundError:
                raise AudiobookAccessRemoved from None
            job = await session.scalar(
                select(Job)
                .where(Job.id == job_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if (
                not job
                or job.status != "running"
                or ensure_utc_datetime(job.updated_at)
                < utc_now() - timedelta(seconds=LEASE_SECONDS)
            ):
                raise TranscriptionLeaseLost
            # Only version stats and the atomic rename are inside this writer fence.
            await run_in_threadpool(publish_subtitles, target, staged)
            job.status = "completed"
            job.updated_at = job.completed_at = utc_now()
            await session.commit()

    async def run_operation(
        self,
        accepted: AcceptedTranscription,
        operation: Callable[[Callable[[], None]], Awaitable[None]],
    ) -> bool:
        """One bounded lease covers acquisition, ASR and publication; no open DB wait."""
        reservation = accepted.reservation
        if reservation is None:
            return False
        if accepted.job is None:
            await reservation.release()
            return False
        lease_lost = asyncio.Event()

        def assert_current() -> None:
            if lease_lost.is_set():
                raise TranscriptionLeaseLost

        async def heartbeat() -> None:
            try:
                while True:
                    await asyncio.sleep(HEARTBEAT_SECONDS)
                    await self._touch(accepted.job.id)
            except asyncio.CancelledError:
                raise
            except Exception:
                lease_lost.set()
                log_event(
                    logger,
                    "audiobook.transcription.lease_lost",
                    level=logging.WARNING,
                    fields={"job_id": accepted.job.id},
                )

        task = asyncio.create_task(heartbeat())
        try:
            await asyncio.wait_for(reservation.wait_for_start(), timeout=LEASE_SECONDS)
            await self._touch(accepted.job.id, start=True)
            await operation(assert_current)
            # New publications complete atomically with their job. Reusing an
            # existing immutable publication only needs this short final phase.
            async with self.session_factory() as session:
                job = await session.scalar(
                    select(Job).where(Job.id == accepted.job.id).with_for_update()
                )
                if job is None:
                    raise TranscriptionLeaseLost
                if job.status != "completed":
                    assert_current()
                    if job.status != "running" or ensure_utc_datetime(
                        job.updated_at
                    ) < utc_now() - timedelta(seconds=LEASE_SECONDS):
                        raise TranscriptionLeaseLost
                    job.status = "completed"
                    job.updated_at = job.completed_at = utc_now()
                    await session.commit()
            return True
        except BaseException as exc:
            error_code = (
                exc.code
                if isinstance(exc, ApplicationError) and exc.code.startswith("usage.")
                else "interrupted"
                if isinstance(exc, (asyncio.CancelledError, TranscriptionLeaseLost))
                else "busy"
                if isinstance(exc, TimeoutError)
                or isinstance(exc, StorageError)
                and exc.retryable
                else "content_unavailable"
                if isinstance(exc, AudiobookAccessRemoved)
                else "content_changed"
                if isinstance(exc, AudiobookContentChangedError)
                else "transcription_failed"
            )
            try:
                await self._fail(accepted.job.id, error_code)
            except Exception:
                log_event(
                    logger,
                    "audiobook.transcription.finalization_failed",
                    level=logging.WARNING,
                    fields={"job_id": accepted.job.id},
                )
            # Ordinary warning calls inherit the active exception traceback from
            # the production LogRecord factory. Provider text/native paths are not
            # domain diagnostics: emit only stable codes via the safe event owner.
            log_event(
                logger,
                "audiobook.transcription.failed",
                level=logging.WARNING,
                fields={"job_id": accepted.job.id, "error_code": error_code},
            )
            if isinstance(exc, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                raise
            return False
        finally:
            if task is not None:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
            await reservation.release()

    async def run(
        self,
        accepted: AcceptedTranscription,
        target: AudiobookTranscriptionTarget,
        engine: BaseTranscriptionEngine,
    ) -> bool:
        async def operation(assert_current: Callable[[], None]) -> None:
            staged = None
            try:
                # Queue admission may have happened before withdrawal. Resolve
                # current access only after the bounded slot is acquired, then
                # close the connection before invoking the external engine.
                async with self.session_factory() as session:
                    user_id = await self._local_job_account(
                        session, accepted.job.id, target
                    )
                    try:
                        await require_local_audiobook_access(
                            session,
                            user_id=user_id,
                            book_id=target.book_id,
                            track_index=target.track_index,
                        )
                    except FileNotFoundError:
                        raise AudiobookAccessRemoved from None
                from app.services.usage.media import media_job_scope

                async with media_job_scope(user_id, f"audiobook:{accepted.job.id}"):
                    content = await transcribe_in_thread(
                        engine, AudioInput.from_file(target.audio_path)
                    )
                assert_current()
                staged = await run_in_threadpool(stage_subtitles, target, content)
                assert_current()
                await self._publish(accepted.job.id, target, staged)
            finally:
                if staged is not None:
                    await run_in_threadpool(staged.unlink, missing_ok=True)

        return await self.run_operation(accepted, operation)
