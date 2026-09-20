"""Trusted RSS audiobook transcript publications bound to exact audio bytes."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import uuid

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionFactory, open_async_session
from app.models.orm import (
    AudiobookAudioAsset,
    AudiobookAudioSource,
    AudiobookPreparedTranscript,
)
from app.services.content.audiobook.audio_asset_service import PreparedAudiobookAudio
from app.services.content.audiobook.audiobook_subtitles import (
    parse_srt_segments,
    subtitle_revision,
)
from app.services.content.core.resource_paths import content_paths


@dataclass(frozen=True, slots=True)
class PreparedAudiobookTranscript:
    publication_id: str
    audio_asset_id: str
    book_id: str
    track_id: str
    media_revision: str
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
        asset: PreparedAudiobookAudio,
        subtitle_path: Path,
        language: str | None,
    ) -> PreparedAudiobookTranscript:
        storage_key = self._relative_storage_key(subtitle_path)
        revision = await run_in_threadpool(subtitle_revision, subtitle_path)
        segments = await run_in_threadpool(parse_srt_segments, subtitle_path)
        normalized_language = (language or "und").strip()[:35] or "und"
        now = utc_now()
        async with open_async_session(self._session_factory) as db:
            existing = await db.scalar(
                select(AudiobookPreparedTranscript).where(
                    AudiobookPreparedTranscript.audio_asset_id == asset.asset_id,
                    AudiobookPreparedTranscript.language == normalized_language,
                )
            )
            if existing is not None:
                # Subscriber-triggered publications are immutable. Regeneration
                # requires a separate maintenance contract with explicit history.
                projection = await self._project(existing)
                if projection is None:
                    raise RuntimeError("Published audiobook transcript is unavailable")
                return projection
            existing = AudiobookPreparedTranscript(
                id=uuid.uuid4().hex,
                audio_asset_id=asset.asset_id,
                book_id=asset.book_id,
                track_id=asset.track_id,
                media_revision=asset.media_revision,
                transcript_revision=revision,
                language=normalized_language,
                storage_key=storage_key,
                segment_count=len(segments),
                updated_at=now,
            )
            db.add(existing)
            try:
                await db.commit()
            except IntegrityError:
                await db.rollback()
                existing = await db.scalar(
                    select(AudiobookPreparedTranscript).where(
                        AudiobookPreparedTranscript.audio_asset_id == asset.asset_id,
                        AudiobookPreparedTranscript.language == normalized_language,
                    )
                )
                if existing is None:
                    raise
            await db.refresh(existing)
        projection = await self._project(existing)
        if projection is None:
            raise RuntimeError("Published audiobook transcript is unavailable")
        return projection

    async def latest_for_source(
        self,
        *,
        book_id: str,
        track_id: str,
        source_revision: str,
    ) -> PreparedAudiobookTranscript | None:
        async with open_async_session(self._session_factory) as db:
            publication = await db.scalar(
                select(AudiobookPreparedTranscript)
                .join(
                    AudiobookAudioAsset,
                    AudiobookAudioAsset.id
                    == AudiobookPreparedTranscript.audio_asset_id,
                )
                .join(
                    AudiobookAudioSource,
                    AudiobookAudioSource.audio_asset_id == AudiobookAudioAsset.id,
                )
                .where(
                    AudiobookAudioSource.book_id == book_id,
                    AudiobookAudioSource.track_id == track_id,
                    AudiobookAudioSource.source_revision == source_revision,
                    AudiobookAudioAsset.status == "ready",
                )
                .order_by(AudiobookPreparedTranscript.created_at.desc())
            )
        return await self._project(publication)

    async def for_exact_revision(
        self,
        *,
        book_id: str,
        track_id: str,
        media_revision: str,
    ) -> PreparedAudiobookTranscript | None:
        async with open_async_session(self._session_factory) as db:
            publication = await db.scalar(
                select(AudiobookPreparedTranscript)
                .where(
                    AudiobookPreparedTranscript.book_id == book_id,
                    AudiobookPreparedTranscript.track_id == track_id,
                    AudiobookPreparedTranscript.media_revision == media_revision,
                )
                .order_by(AudiobookPreparedTranscript.created_at.desc())
            )
        return await self._project(publication)

    async def _project(
        self, publication: AudiobookPreparedTranscript | None
    ) -> PreparedAudiobookTranscript | None:
        if publication is None:
            return None
        try:
            path = self._resolve_storage_key(publication.storage_key)
        except ValueError:
            return None
        if not await run_in_threadpool(path.is_file):
            return None
        return PreparedAudiobookTranscript(
            publication_id=publication.id,
            audio_asset_id=publication.audio_asset_id,
            book_id=publication.book_id,
            track_id=publication.track_id,
            media_revision=publication.media_revision,
            transcript_revision=publication.transcript_revision,
            language=publication.language,
            path=path,
            segment_count=publication.segment_count,
        )

    @staticmethod
    def _relative_storage_key(path: Path) -> str:
        root = content_paths.root.resolve()
        resolved = path.resolve(strict=True)
        if not resolved.is_relative_to(root):
            raise ValueError("Audiobook transcript escaped content storage")
        return resolved.relative_to(root).as_posix()

    @staticmethod
    def _resolve_storage_key(storage_key: str) -> Path:
        root = content_paths.root.resolve()
        resolved = (root / storage_key).resolve()
        if not resolved.is_relative_to(root):
            raise ValueError("Audiobook transcript escaped content storage")
        return resolved
