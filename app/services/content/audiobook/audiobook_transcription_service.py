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
from app.services.content.audiobook.audiobook_subtitles import (
    AudiobookTranscriptionTarget,
    publish_subtitles,
    stage_subtitles,
)
from app.services.transcription import AudioInput, BaseTranscriptionEngine
from app.services.transcription.job_limiter import BoundedJobLimiter, JobReservation

logger = logging.getLogger(__name__)
ACTIVE = ("queued", "running")
LEASE_SECONDS = 120
HEARTBEAT_SECONDS = 20


class AudiobookTranscriptionBusy(Exception):
    pass


class TranscriptionLeaseLost(Exception):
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
        self, resource_key: str, *, user_id: str | None = None
    ) -> AudiobookTranscriptionJobResponse | None:
        async with self.session_factory() as session:
            now = utc_now()
            await session.execute(
                update(Job)
                .where(
                    Job.resource_key == resource_key,
                    Job.status.in_(ACTIVE),
                    Job.updated_at < now - timedelta(seconds=LEASE_SECONDS),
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
        existing = await self.latest(resource_key, user_id=user_id)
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
            existing = await self.latest(resource_key, user_id=user_id)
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

    async def _publish(
        self, job_id: str, target: AudiobookTranscriptionTarget, staged: Path
    ) -> None:
        async with self.session_factory() as session:
            if session.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(session)
            job = await session.scalar(
                select(Job).where(Job.id == job_id).with_for_update()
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

    async def run_after_prepare(
        self,
        accepted: AcceptedTranscription,
        prepare: Callable[[], Awaitable[AudiobookTranscriptionTarget | None]],
        engine: BaseTranscriptionEngine,
        *,
        on_completed: Callable[[AudiobookTranscriptionTarget], Awaitable[None]]
        | None = None,
    ) -> bool:
        reservation = accepted.reservation
        if reservation is None:
            return False
        if accepted.job is None:
            await reservation.release()
            return False
        try:
            await reservation.wait_for_start()
            target = await prepare()
            if target is None:
                # Acquisition found an existing exact-byte publication. No ASR or
                # subtitle write is needed, but the requester's job is complete.
                async with self.session_factory() as session:
                    now = utc_now()
                    await session.execute(
                        update(Job)
                        .where(Job.id == accepted.job.id, Job.status.in_(ACTIVE))
                        .values(status="completed", updated_at=now, completed_at=now)
                    )
                    await session.commit()
                await reservation.release()
                return True
        except BaseException as exc:
            code = (
                "interrupted"
                if isinstance(exc, asyncio.CancelledError)
                else "prepare_failed"
            )
            try:
                await self._fail(accepted.job.id, code)
            finally:
                await reservation.release()
            logger.warning(
                "Audiobook transcription preparation failed: job=%s code=%s",
                accepted.job.id,
                code,
            )
            if isinstance(exc, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                raise
            return False
        completed = await self.run(accepted, target, engine)
        if completed and on_completed is not None:
            await on_completed(target)
        return completed

    async def run(
        self,
        accepted: AcceptedTranscription,
        target: AudiobookTranscriptionTarget,
        engine: BaseTranscriptionEngine,
    ) -> bool:
        reservation = accepted.reservation
        if reservation is None or accepted.job is None:
            return False
        lease_lost = asyncio.Event()

        async def heartbeat() -> None:
            try:
                while True:
                    await asyncio.sleep(HEARTBEAT_SECONDS)
                    await self._touch(accepted.job.id)
            except asyncio.CancelledError:
                raise
            except Exception:
                lease_lost.set()
                logger.warning(
                    "Audiobook transcription lease lost: job=%s", accepted.job.id
                )

        task = asyncio.create_task(heartbeat())
        staged = None
        completed = False
        error_code = "transcription_failed"
        try:
            await reservation.wait_for_start()
            await self._touch(accepted.job.id, start=True)

            def transcribe() -> str:
                result = engine.transcribe(AudioInput.from_file(target.audio_path))
                return segments_to_srt(result.segments)

            content = await run_in_threadpool(transcribe)
            if lease_lost.is_set():
                raise TranscriptionLeaseLost
            staged = await run_in_threadpool(stage_subtitles, target, content)
            if lease_lost.is_set():
                raise TranscriptionLeaseLost
            error_code = "content_changed"
            await self._publish(accepted.job.id, target, staged)
            completed = True
        except BaseException as exc:
            if isinstance(exc, (asyncio.CancelledError, TranscriptionLeaseLost)):
                error_code = "interrupted"
            elif not isinstance(exc, ValueError):
                error_code = "transcription_failed"
            try:
                await self._fail(accepted.job.id, error_code)
            except Exception:
                logger.warning(
                    "Could not finalize audiobook job: job=%s", accepted.job.id
                )
            logger.warning(
                "Audiobook transcription failed: job=%s code=%s",
                accepted.job.id,
                error_code,
            )
            if isinstance(exc, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                raise
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
            if staged is not None:
                try:
                    await run_in_threadpool(staged.unlink, missing_ok=True)
                except OSError:
                    logger.warning(
                        "Could not remove audiobook subtitle staging file: job=%s",
                        accepted.job.id,
                    )
            await reservation.release()
        return completed
