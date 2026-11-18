"""Immutable RSS transcripts, independent of server-side audio storage."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
import hashlib
from pathlib import Path
import uuid

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import AsyncSessionFactory, open_async_session
from app.db.pragmas import begin_sqlite_write
from app.models.orm import AudiobookPreparedTranscript, AudiobookTranscriptionJob
from app.services.content.audiobook.audiobook_subtitles import parse_srt_segments
from app.services.content.audiobook.audiobook_transcription_service import (
    LEASE_SECONDS,
    TranscriptionLeaseLost,
)
from app.services.content.core.resource_paths import content_paths


@dataclass(frozen=True, slots=True)
class PreparedAudiobookTranscript:
    publication_id: str
    book_id: str
    track_id: str
    source_revision: str
    transcript_revision: str
    language: str
    path: Path
    segment_count: int


class AudiobookPreparedTranscriptService:
    def __init__(self, session_factory: AsyncSessionFactory) -> None:
        self._session_factory = session_factory

    async def publish(
        self,
        *,
        book_id: str,
        track_id: str,
        source_revision: str,
        subtitle_path: Path,
        language: str | None,
        job_id: str | None = None,
    ) -> PreparedAudiobookTranscript:
        def inspect_candidate():
            path = subtitle_path.resolve(strict=True)
            root = content_paths.rss_audiobook_transcripts.resolve()
            if not path.is_relative_to(root):
                raise ValueError("Audiobook transcript escaped its managed root")
            segments = parse_srt_segments(path)
            if not segments:
                raise ValueError("Audiobook transcript has no timed text")
            with path.open("rb") as stream:
                revision = hashlib.file_digest(stream, "sha256").hexdigest()
            return (
                path.relative_to(content_paths.root.resolve()).as_posix(),
                revision,
                len(segments),
            )

        storage_key, revision, segment_count = await run_in_threadpool(
            inspect_candidate
        )
        normalized_language = (language or "und").strip()[:35] or "und"
        query = select(AudiobookPreparedTranscript).where(
            AudiobookPreparedTranscript.book_id == book_id,
            AudiobookPreparedTranscript.track_id == track_id,
            AudiobookPreparedTranscript.source_revision == source_revision,
            AudiobookPreparedTranscript.language == normalized_language,
            AudiobookPreparedTranscript.transcript_revision == revision,
        )

        async def admitted_job(db):
            if job_id is None:
                return None
            job = await db.scalar(
                select(AudiobookTranscriptionJob)
                .where(AudiobookTranscriptionJob.id == job_id)
                .with_for_update()
            )
            if (
                job is None
                or job.status != "running"
                or job.book_id != book_id
                or job.track_id != track_id
                or job.media_revision != source_revision
                or ensure_utc_datetime(job.updated_at)
                < utc_now() - timedelta(seconds=LEASE_SECONDS)
            ):
                raise TranscriptionLeaseLost
            return job

        # SQLite needs writer admission before any connection/transaction is
        # opened; the measured read-session helper checks out too early here.
        async with self._session_factory() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            job = await admitted_job(db)
            publication = await db.scalar(query)
            if publication is None:
                publication = AudiobookPreparedTranscript(
                    id=uuid.uuid4().hex,
                    book_id=book_id,
                    track_id=track_id,
                    source_revision=source_revision,
                    transcript_revision=revision,
                    language=normalized_language,
                    storage_key=storage_key,
                    segment_count=segment_count,
                )
                db.add(publication)
            if job is not None:
                job.status = "completed"
                job.updated_at = job.completed_at = utc_now()
            try:
                await db.commit()
            except IntegrityError:
                await db.rollback()
                if db.get_bind().dialect.name == "sqlite":
                    await begin_sqlite_write(db)
                publication = await db.scalar(query)
                if publication is None:
                    raise
                job = await admitted_job(db)
                if job is not None:
                    job.status = "completed"
                    job.updated_at = job.completed_at = utc_now()
                await db.commit()
            await db.refresh(publication)
            result = self._snapshot(publication)
        if result is None or not await run_in_threadpool(result.path.is_file):
            raise RuntimeError("Published audiobook transcript is unavailable")
        return result

    async def latest_for_source(
        self,
        *,
        book_id: str,
        track_id: str,
        source_revision: str,
        language: str | None = None,
    ) -> PreparedAudiobookTranscript | None:
        async with open_async_session(self._session_factory) as db:
            publication = await db.scalar(
                select(AudiobookPreparedTranscript)
                .where(
                    AudiobookPreparedTranscript.book_id == book_id,
                    AudiobookPreparedTranscript.track_id == track_id,
                    AudiobookPreparedTranscript.source_revision == source_revision,
                    AudiobookPreparedTranscript.language
                    == ((language or "und").strip()[:35] or "und"),
                )
                .order_by(AudiobookPreparedTranscript.created_at.desc())
                .limit(1)
            )
            result = self._snapshot(publication)
        if result is None or not await run_in_threadpool(result.path.is_file):
            return None
        return result

    async def discard_unpublished(self, path: Path) -> None:
        """A cancellation after commit must not delete a published artifact."""
        resolved = path.resolve()
        if not resolved.is_relative_to(
            content_paths.rss_audiobook_transcripts.resolve()
        ):
            raise ValueError("Audiobook transcript escaped its managed root")
        key = resolved.relative_to(content_paths.root.resolve()).as_posix()
        async with open_async_session(self._session_factory) as db:
            exists = await db.scalar(
                select(AudiobookPreparedTranscript.id)
                .where(AudiobookPreparedTranscript.storage_key == key)
                .limit(1)
            )
        if exists is None:
            await run_in_threadpool(resolved.unlink, missing_ok=True)

    @staticmethod
    def _snapshot(
        publication: AudiobookPreparedTranscript | None,
    ) -> PreparedAudiobookTranscript | None:
        if publication is None:
            return None
        path = (content_paths.root.resolve() / publication.storage_key).resolve()
        if not path.is_relative_to(content_paths.rss_audiobook_transcripts.resolve()):
            return None
        return PreparedAudiobookTranscript(
            publication_id=publication.id,
            book_id=publication.book_id,
            track_id=publication.track_id,
            source_revision=publication.source_revision,
            transcript_revision=publication.transcript_revision,
            language=publication.language,
            path=path,
            segment_count=publication.segment_count,
        )
