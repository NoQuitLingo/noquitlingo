"""App-owned transcription of admitted immutable recordings into normalized SQL.

Reuse the domain's existing bounded queue/jobs/heartbeats. Physical recording work
is serialized, but only the requesting account/chapter chooses a new immutable
publication. M4B remains a full-recording transcript with absolute cue times.
"""

import asyncio
from contextlib import AsyncExitStack
import hashlib
import logging
from pathlib import PurePosixPath
import re

from sqlalchemy import select

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_orm import AudiobookTranscriptionJob as Job
from app.services.content.audiobook.audiobook_access import (
    lock_local_audiobook_publication,
)
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.audiobook_subtitles import (
    AudiobookContentChangedError,
)
from app.services.content.audiobook.audiobook_transcription_service import (
    LEASE_SECONDS,
    AudiobookAccessRemoved,
    AudiobookTranscriptionBusy,
    AudiobookTranscriptionService,
    TranscriptionLeaseLost,
)
from app.services.content.audiobook.generated_transcript_preparation import (
    prepare_generated_transcript,
)
from app.services.content.audiobook.generated_transcripts import (
    GeneratedTranscriptIdentity,
    record_generated_transcript,
    reusable_generated_transcript,
)
from app.services.content.audiobook.managed_audiobook_bundle import (
    initialize_audiobook_transcript_default,
    resolve_audiobook_bundle,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptIdentity,
    TranscriptPublicationError,
    publish_normalized_transcript,
    replace_transcript_selection,
)
from app.services.content.audiobook.transcript_publication import (
    persist_transcript_file,
)
from app.services.content.core.managed_resource_read import write_resource
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError, log_event
from app.services.core.storage_work import drain_task

logger = logging.getLogger(__name__)


def managed_transcription_resource_key(read):
    # Existing engine contract is automatic language, hence 'und'; neither UI
    # locale nor a title/URL/client digest may broaden exact recording identity.
    resource = read.media.media
    return hashlib.sha256(
        f"managed-audiobook-asr-v1\0{resource.object_sha256}\0{resource.object_size}\0whole\0und".encode()
    ).hexdigest()


def managed_generation_identity(read, engine, *, allow_reuse=True):
    fingerprint = getattr(engine, "reuse_fingerprint", None) if allow_reuse else None
    if (
        not isinstance(fingerprint, str)
        or re.fullmatch(r"[0-9a-f]{64}", fingerprint) is None
    ):
        return None  # Undeclared/invalid engine evidence conservatively opts out.
    resource = read.media.media
    return GeneratedTranscriptIdentity(
        resource.object_sha256,
        resource.object_size,
        "und",  # Existing request contract: automatic/unspecified, not UI locale.
        hashlib.sha256(
            f"audiobook-canonical-timed-text-v1\0{fingerprint}".encode()
        ).hexdigest(),
    )


def _unavailable():
    return ApplicationError(
        code="audiobook.transcription_runtime_unavailable",
        status_code=503,
        safe_message="Audiobook transcription is temporarily unavailable. Try again later.",
        retryable=True,
        headers={"Cache-Control": "private, no-store"},
    )


async def _finish(operation):
    task = asyncio.create_task(operation)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await drain_task(task)
        raise


class ManagedAudiobookTranscription:
    def __init__(self, files, session_factory, limiter):
        self.files, self.sessions = files, session_factory
        self.jobs = AudiobookTranscriptionService(session_factory, limiter)
        self._starts = set()
        self._tasks = set()
        self._cleanup = set()
        self._closed = False
        self._shutdown = None

    async def status(self, read, *, user_id):
        job = await self.jobs.latest(
            managed_transcription_resource_key(read),
            user_id=user_id,
            book_id=read.media.book_id,
            track_id=build_local_audiobook_track_id(
                read.media.book_id, read.media.track_index
            ),
            media_revision=read.media.directory.revision,
        )
        # latest() can expire a durable lease; re-admit after that SQL phase.
        async with self.sessions() as db:
            current = await resolve_audiobook_bundle(
                db,
                user_id=user_id,
                book_id=read.media.book_id,
                track_index=read.media.track_index,
            )
        if current is None or current.binding != read.binding:
            raise AudiobookContentChangedError()
        return current, job

    async def start(self, read, *, user_id, engine, force=False, allow_reuse=True):
        if self._closed:
            raise _unavailable()
        generation = managed_generation_identity(read, engine, allow_reuse=allow_reuse)
        task = asyncio.create_task(
            self._start(read, user_id, engine, force, generation)
        )
        self._starts.add(task)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # A committed accepted job must either be scheduled or terminalized,
            # even when the initiating HTTP request disappears mid-commit.
            await drain_task(task)
            raise
        finally:
            self._starts.discard(task)

    async def _start(self, read, user_id, engine, force, generation):
        read = await initialize_audiobook_transcript_default(
            self.sessions, read, user_id
        )
        if read.selected is not None and not force:
            raise ApplicationError(
                code="audiobook.transcript.exists",
                status_code=409,
                safe_message="A transcript already exists. Choose regenerate to replace your selection.",
                headers={"Cache-Control": "private, no-store"},
            )
        accepted = await self.jobs.accept_identity(
            resource_key=managed_transcription_resource_key(read),
            user_id=user_id,
            book_id=read.media.book_id,
            track_index=read.media.track_index,
            track_id=build_local_audiobook_track_id(
                read.media.book_id, read.media.track_index
            ),
            media_revision=read.media.directory.revision,
            source_kind="managed",
        )
        if accepted.reservation is None:
            if accepted.job is None:
                # Another account/chapter owns the physical recording slot. Do
                # not claim acceptance without a private trackable job or reveal
                # that other owner's identity. The existing busy action is retry.
                raise AudiobookTranscriptionBusy
            return accepted.job
        if self._closed:
            await _finish(self._retire(accepted))
            raise _unavailable()
        task = asyncio.create_task(
            self._run(accepted, read, user_id, engine, force, generation)
        )
        self._tasks.add(task)
        task.add_done_callback(lambda done: self._done(done, accepted))
        return accepted.job

    def _done(self, task, accepted):
        self._tasks.discard(task)
        if not task.cancelled():
            task.exception()
        # Even cancellation before the coroutine's first instruction owns a
        # reservation/job. Keep terminal cleanup registered until it completes.
        cleanup = asyncio.create_task(self._retire(accepted))
        self._cleanup.add(cleanup)
        cleanup.add_done_callback(self._cleanup_done)

    def _cleanup_done(self, task):
        self._cleanup.discard(task)
        if not task.cancelled() and (failure := task.exception()) is not None:
            log_event(
                logger,
                "audiobook.transcription.cleanup_failed",
                level=logging.WARNING,
                fields={"exception_class": type(failure).__name__},
            )

    async def _retire(self, accepted):
        try:
            if accepted.job is not None:
                await self.jobs._fail(accepted.job.id, "interrupted")
        finally:
            if accepted.reservation is not None:
                await accepted.reservation.release()

    async def _recheck(self, read, user_id):
        async with self.sessions() as db:
            try:
                current = await resolve_audiobook_bundle(
                    db,
                    user_id=user_id,
                    book_id=read.media.book_id,
                    track_index=read.media.track_index,
                )
            except FileNotFoundError:
                raise AudiobookAccessRemoved from None
        if current != read:
            raise AudiobookContentChangedError()

    async def _publish(self, job_id, read, user_id, document, generation):
        async with self.sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            try:
                await lock_local_audiobook_publication(
                    db,
                    user_id=user_id,
                    book_id=read.media.book_id,
                    track_index=read.media.track_index,
                )
                current = await resolve_audiobook_bundle(
                    db,
                    user_id=user_id,
                    book_id=read.media.book_id,
                    track_index=read.media.track_index,
                )
            except FileNotFoundError:
                raise AudiobookAccessRemoved from None
            if current != read:
                raise AudiobookContentChangedError()
            job = await db.scalar(select(Job).where(Job.id == job_id).with_for_update())
            if (
                job is None
                or job.status != "running"
                or job.source_kind != "managed"
                or job.user_id != user_id
                or job.book_id != read.media.book_id
                or job.track_index != read.media.track_index
                or job.track_id
                != build_local_audiobook_track_id(
                    read.media.book_id, read.media.track_index
                )
                or job.media_revision != read.media.directory.revision
                or job.resource_key != managed_transcription_resource_key(read)
                or (utc_now() - ensure_utc_datetime(job.updated_at)).total_seconds()
                > LEASE_SECONDS
            ):
                raise TranscriptionLeaseLost
            publication = await publish_normalized_transcript(
                db,
                identity=TranscriptIdentity(
                    job.book_id, job.track_id, job.media_revision
                ),
                language="und",
                document=document,
            )
            try:
                await replace_transcript_selection(
                    db,
                    user_id=user_id,
                    publication=publication,
                    expected_publication_id=read.selected.id if read.selected else None,
                )
            except TranscriptPublicationError:
                raise AudiobookContentChangedError() from None
            if generation is not None:
                await record_generated_transcript(
                    db, identity=generation, document=document
                )
            job.status = "completed"
            job.updated_at = job.completed_at = utc_now()
            await db.commit()

    async def _run(self, accepted, read, user_id, engine, force, generation):
        async def operation(assert_current):
            await self._recheck(read, user_id)  # Queue waits are not admission.
            if generation is not None and not force:
                async with self.sessions() as db:
                    reusable = await reusable_generated_transcript(
                        db, identity=generation
                    )
                if reusable is not None:
                    assert_current()
                    # Bind to this admitted chapter/account under the same final
                    # job/choice fence; evidence is never a hash-only access grant.
                    await _finish(
                        self._publish(
                            accepted.job.id, read, user_id, reusable, generation
                        )
                    )
                    return
            if self.files.workspaces is None:
                raise StorageError("storage.workspace_unconfigured")
            resource = read.media.media
            # One request-owned verified materialization, not a copy on top of a
            # full cache download. Retain the admitted suffix for native engines.
            async with AsyncExitStack() as owners:
                raw = await owners.enter_async_context(
                    self.files.workspaces.acquire(resource.object_size)
                )
                audio = raw.root / PurePosixPath(resource.resource.key).name
                await write_resource(
                    self.files, resource, audio, maximum=resource.object_size
                )
                await self._recheck(read, user_id)
                assert_current()
                prepared = await owners.enter_async_context(
                    prepare_generated_transcript(self.files, engine, audio)
                )
                assert_current()
                document = await persist_transcript_file(
                    self.files,
                    self.sessions,
                    operation_key=f"asr:{accepted.job.id}",
                    prepared=prepared,
                )
                assert_current()
                await _finish(
                    self._publish(accepted.job.id, read, user_id, document, generation)
                )

        # Cancel the domain operation once, then drain it under repeated caller
        # cancellation. Its heartbeat/failure/queue cleanup must also finish.
        task = asyncio.create_task(self.jobs.run_operation(accepted, operation))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            task.cancel()
            await drain_task(task)
            raise

    async def _stop(self):
        if self._starts:
            await asyncio.gather(*tuple(self._starts), return_exceptions=True)
        tasks = tuple(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        # done callbacks register cleanup before this gather resumes.
        while self._cleanup:
            await asyncio.gather(*tuple(self._cleanup), return_exceptions=True)

    async def aclose(self):
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
