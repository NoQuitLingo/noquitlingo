"""App-owned URL-first RSS ASR into normalized SQL and private selections.

A publisher revision is NOT server-verified audio evidence. No permanent audio or
SRT is created, and only an explicit request can bind reusable chapter text.
"""

import asyncio
from contextlib import AsyncExitStack
import hashlib

from sqlalchemy import select

from app.config import settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_orm import AudiobookTranscriptionJob as Job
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
from app.services.content.audiobook.feed_module import AudiobookFeedModuleError
from app.services.content.audiobook.generated_transcript_preparation import (
    prepare_generated_transcript,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptPublicationError,
    publish_normalized_transcript,
    replace_transcript_selection,
)
from app.services.content.audiobook.remote_media import download_remote_audio
from app.services.content.audiobook.rss_transcripts import (
    resolve_rss_transcript,
    reusable_rss_transcript,
    rss_changed,
)
from app.services.content.audiobook.transcript_publication import (
    persist_transcript_file,
)
from app.services.content.audiobook.transcription_tasks import (
    TranscriptionTasks,
    finish_transcription_phase as _finish,
)
from app.services.content.podcast.podcast_upstream import proxy_for_audio_url
from app.services.content.podcast.url_policy import resolve_podcast_url
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError
from app.services.core.storage_work import drain_task
from app.services.transcription import AudioInput


def rss_transcription_resource_key(track_id: str, source_revision: str) -> str:
    """Serialize chapter/source work without claiming exact audio identity."""
    return hashlib.sha256(
        f"rss-audiobook\0{track_id}\0{source_revision}".encode("utf-8")
    ).hexdigest()


class RssAudiobookTranscription(TranscriptionTasks):
    def __init__(self, files, session_factory, limiter):
        self.files, self.sessions = files, session_factory
        super().__init__(AudiobookTranscriptionService(session_factory, limiter))

    async def read(self, *, user_id, book_id, track_id):
        async def snapshot():
            async with self.sessions() as db:
                return await resolve_rss_transcript(
                    db, user_id=user_id, book_id=book_id, track_id=track_id
                )

        return await _finish(snapshot())

    async def status(self, read, *, user_id):
        source = read.source
        job = await _finish(
            self.jobs.latest(
                rss_transcription_resource_key(source.track_id, source.media_revision),
                user_id=user_id,
                book_id=source.book_id,
                track_id=source.track_id,
                media_revision=source.media_revision,
            )
        )
        if job is not None and job.error_code not in {
            None,
            "interrupted",
            "busy",
            "content_unavailable",
            "content_changed",
            "transcription_failed",
        }:
            job = job.model_copy(update={"error_code": "transcription_failed"})
        current = await self.read(
            user_id=user_id, book_id=source.book_id, track_id=source.track_id
        )
        if current != read:
            raise rss_changed()
        return current, job

    async def start(
        self, read, *, user_id, engine=None, engine_loader=None, force=False
    ):
        return await self.start_owned(
            self._start, read, user_id, engine, engine_loader, force
        )

    async def _start(self, read, user_id, engine, engine_loader, force):
        # Reuse is a deliberate private mutation, never a side effect of a read.
        # Run it before engine initialization so reusable text needs no provider.
        async with self.sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            current = await resolve_rss_transcript(
                db,
                user_id=user_id,
                book_id=read.source.book_id,
                track_id=read.source.track_id,
                lock=True,
            )
            if current != read:
                raise rss_changed()
            if read.choice is not None and not force:
                if read.selected is None:
                    raise ApplicationError(
                        code="audiobook.transcript.exists",
                        status_code=409,
                        safe_message="Choose regenerate to replace your retained transcript selection.",
                        headers={"Cache-Control": "private, no-store"},
                    )
                return None
            if not force:
                reusable = await reusable_rss_transcript(db, read)
                if reusable is not None:
                    await replace_transcript_selection(
                        db,
                        user_id=user_id,
                        publication=reusable,
                        expected_publication_id=None,
                    )
                    await db.commit()
                    return None
        if engine is None:
            engine = await engine_loader()
        # This is still an HTTP start: preserve public denial/conflict errors.
        await self.status(read, user_id=user_id)
        source = read.source
        accepted = await self.jobs.accept_identity(
            resource_key=rss_transcription_resource_key(
                source.track_id, source.media_revision
            ),
            user_id=user_id,
            book_id=source.book_id,
            track_index=source.track_index,
            track_id=source.track_id,
            media_revision=source.media_revision,
            source_kind="rss",
        )
        if accepted.reservation is None:
            if accepted.job is None:
                raise AudiobookTranscriptionBusy
            return accepted.job
        await self.schedule(accepted, self._run, read, user_id, engine)
        return accepted.job

    async def _recheck(self, read, user_id):
        try:
            current = await self.read(
                user_id=user_id,
                book_id=read.source.book_id,
                track_id=read.source.track_id,
            )
        except AudiobookFeedModuleError:
            raise AudiobookAccessRemoved from None
        if current != read:
            raise AudiobookContentChangedError()

    async def _publish(self, job_id, read, user_id, document):
        async with self.sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            try:
                current = await resolve_rss_transcript(
                    db,
                    user_id=user_id,
                    book_id=read.source.book_id,
                    track_id=read.source.track_id,
                    lock=True,
                )
            except AudiobookFeedModuleError:
                raise AudiobookAccessRemoved from None
            if current != read:
                raise AudiobookContentChangedError()
            # The source/item/unit/subscription fence precedes the durable job.
            source = read.source
            job = await db.scalar(select(Job).where(Job.id == job_id).with_for_update())
            if (
                job is None
                or job.status != "running"
                or job.source_kind != "rss"
                or job.user_id != user_id
                or job.book_id != source.book_id
                or job.track_id != source.track_id
                or job.track_index != source.track_index
                or job.media_revision != source.media_revision
                or job.resource_key
                != rss_transcription_resource_key(
                    source.track_id, source.media_revision
                )
                or (utc_now() - ensure_utc_datetime(job.updated_at)).total_seconds()
                > LEASE_SECONDS
            ):
                raise TranscriptionLeaseLost
            publication = await publish_normalized_transcript(
                db, identity=read.identity, language=read.language, document=document
            )
            try:
                await replace_transcript_selection(
                    db,
                    user_id=user_id,
                    publication=publication,
                    expected_publication_id=read.choice.id if read.choice else None,
                )
            except TranscriptPublicationError:
                raise AudiobookContentChangedError() from None
            job.status = "completed"
            job.updated_at = job.completed_at = utc_now()
            await db.commit()

    async def _run(self, accepted, read, user_id, engine):
        async def operation(assert_current):
            await self._recheck(read, user_id)  # After the shared ASR queue wait.
            if self.files.workspaces is None:
                raise StorageError("storage.workspace_unconfigured")
            async with AsyncExitStack() as owners:
                source = read.source
                if engine.supports_url_input:
                    await _finish(
                        resolve_podcast_url(
                            source.enclosure_url,
                            proxy_configured=bool(
                                proxy_for_audio_url(source.enclosure_url)
                            ),
                            trusted_dns_cidrs=settings.PODCAST_TRUSTED_DNS_CIDRS,
                        )
                    )
                    audio = AudioInput.from_url(source.enclosure_url)
                else:
                    maximum = min(settings.AUDIOBOOK_RSS_AUDIO_MAX_BYTES, 2 * 1024**3)
                    workspace = await owners.enter_async_context(
                        self.files.workspaces.acquire(maximum)
                    )
                    await self._recheck(read, user_id)
                    assert_current()
                    # Drain the bounded transfer before releasing its workspace,
                    # including repeated cancellation while its native write exits.
                    downloaded = await _finish(
                        download_remote_audio(
                            upstream_url=source.enclosure_url,
                            resource_id=source.track_id,
                            destination=workspace.root / "audio.mp3",
                            max_bytes=maximum,
                        )
                    )
                    audio = await self.files.work.run(
                        AudioInput.from_file, downloaded.path
                    )
                await self._recheck(read, user_id)
                assert_current()
                prepared = await owners.enter_async_context(
                    prepare_generated_transcript(self.files, engine, audio)
                )
                await self._recheck(read, user_id)
                assert_current()
                document = await persist_transcript_file(
                    self.files,
                    self.sessions,
                    operation_key=f"asr:{accepted.job.id}",
                    prepared=prepared,
                )
                assert_current()
                await _finish(self._publish(accepted.job.id, read, user_id, document))

        async def funded_operation():
            from app.services.usage.media import media_job_scope

            async with media_job_scope(user_id, f"audiobook:{accepted.job.id}"):
                return await self.jobs.run_operation(accepted, operation)

        task = asyncio.create_task(funded_operation())
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            task.cancel()
            await drain_task(task)
            raise
