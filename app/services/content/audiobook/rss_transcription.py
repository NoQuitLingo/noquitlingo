"""URL-first RSS transcription; only file-only engines need temporary audio."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from contextlib import suppress
import hashlib
import os
from pathlib import Path
import tempfile
import uuid

from fastapi.concurrency import run_in_threadpool

from app.config import settings
from app.core.db import AsyncSessionFactory
from app.services.content.audiobook.audiobook_transcription_service import (
    AcceptedTranscription,
    AudiobookTranscriptionService,
    transcribe_in_thread,
)
from app.services.content.audiobook.feed_module import (
    AudiobookFeedModule,
    RssAudiobookTrackSource,
)
from app.services.content.audiobook.prepared_transcript_service import (
    AudiobookPreparedTranscriptService,
)
from app.services.content.audiobook.remote_media import download_remote_audio
from app.services.content.core.resource_paths import content_paths
from app.services.content.podcast.podcast_upstream import proxy_for_audio_url
from app.services.content.podcast.url_policy import resolve_podcast_url
from app.services.transcription import AudioInput, BaseTranscriptionEngine


def rss_transcription_resource_key(track_id: str, source_revision: str) -> str:
    """Serialize chapter/source work without claiming exact audio identity."""
    return hashlib.sha256(
        f"rss-audiobook\0{track_id}\0{source_revision}".encode("utf-8")
    ).hexdigest()


def _write_candidate(source: RssAudiobookTrackSource, content: str) -> Path:
    root = content_paths.rss_audiobook_transcripts.resolve()
    directory = (
        root / source.book_id / source.track_id / str(source.media_revision)
    ).resolve()
    if not directory.is_relative_to(root):
        raise ValueError("RSS audiobook transcript escaped its managed root")
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{uuid.uuid4().hex}.srt"
    created = False
    try:
        with path.open("x", encoding="utf-8", newline="\n") as stream:
            created = True
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        return path
    except BaseException:
        if created:
            path.unlink(missing_ok=True)
        raise


async def run_rss_transcription(
    *,
    service: AudiobookTranscriptionService,
    accepted: AcceptedTranscription,
    session_factory: AsyncSessionFactory,
    source: RssAudiobookTrackSource,
    engine: BaseTranscriptionEngine,
    force: bool = False,
) -> None:
    if source.media_revision is None:
        raise ValueError("RSS audiobook source revision is required")
    publications = AudiobookPreparedTranscriptService(session_factory)
    module = AudiobookFeedModule(session_factory)

    async def mark_ready(publication) -> None:
        await module.set_transcript_status(
            book_id=source.book_id,
            track_id=source.track_id,
            source_revision=source.media_revision,
            status="ready",
            subtitle_path=publication.path,
            transcript_revision=publication.transcript_revision,
        )

    async def operation(assert_current: Callable[[], None]) -> None:
        existing = await publications.latest_for_source(
            book_id=source.book_id,
            track_id=source.track_id,
            source_revision=source.media_revision,
            language=source.language,
        )
        if existing is not None and not force:
            await mark_ready(existing)
            return
        temporary = None
        candidate = None
        try:
            if engine.supports_url_input:
                # No HEAD, media GET, or permanent audio cache is needed. Provider
                # credentials belong to its API request, never the publisher URL.
                await resolve_podcast_url(
                    source.enclosure_url,
                    proxy_configured=bool(proxy_for_audio_url(source.enclosure_url)),
                    trusted_dns_cidrs=settings.PODCAST_TRUSTED_DNS_CIDRS,
                )
                audio = AudioInput.from_url(source.enclosure_url)
            else:
                temporary = await run_in_threadpool(
                    tempfile.TemporaryDirectory, prefix="lumora-audiobook-"
                )
                downloaded = await download_remote_audio(
                    upstream_url=source.enclosure_url,
                    resource_id=source.track_id,
                    destination=Path(temporary.name) / "audio.mp3",
                    max_bytes=settings.AUDIOBOOK_RSS_AUDIO_MAX_BYTES,
                )
                audio = AudioInput.from_file(downloaded.path)
            assert_current()
            content = await transcribe_in_thread(engine, audio)
            assert_current()
            candidate = await run_in_threadpool(_write_candidate, source, content)
            assert_current()
            # Finish the short commit phase even if the HTTP worker is cancelled,
            # then clean only unreferenced private candidates.
            publication_task = asyncio.create_task(
                publications.publish(
                    book_id=source.book_id,
                    track_id=source.track_id,
                    source_revision=source.media_revision,
                    language=source.language,
                    subtitle_path=candidate,
                    job_id=accepted.job.id,
                )
            )
            try:
                publication = await asyncio.shield(publication_task)
            except asyncio.CancelledError:
                with suppress(Exception):
                    publication = await publication_task
                    await mark_ready(publication)
                raise
            await mark_ready(publication)
        finally:
            try:
                if temporary is not None:
                    await run_in_threadpool(temporary.cleanup)
            finally:
                if candidate is not None:
                    await publications.discard_unpublished(candidate)

    completed = False
    try:
        completed = await service.run_operation(accepted, operation)
    finally:
        if not completed:
            await module.set_transcript_status(
                book_id=source.book_id,
                track_id=source.track_id,
                source_revision=source.media_revision,
                status="failed",
            )
