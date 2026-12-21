"""Bounded, ephemeral ASR of played PCM. No publisher fetch or transcript writes."""

import asyncio
import base64
from contextlib import contextmanager
from functools import partial

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select

from app.config import Settings, settings
from app.core.db import AsyncSessionFactory, open_async_session
from app.models.content.podcast_alignment_schemas import (
    PodcastAlignmentRequest,
    PodcastAlignmentResponse,
    PodcastRecentTranscriptionResponse,
    PodcastPreparedAudio,
)
from app.models.content.podcast_orm import PodcastEpisode
from app.services.asr import AsrRoute
from app.services.core.ai_consent import require_live_consent
from app.services.voice.realtime_caption.configured import resolve_caption_profile
from app.services.voice.realtime_caption.models import (
    RealtimeCaptionAdapter,
    ResolvedCaptionProfile,
)
from app.services.voice.realtime_caption.timed_words import recognize_timed_words
from app.services.voice.shared.errors import ProviderProtocolError, VoiceError
from .alignment import TimedText, estimate_alignment
from .clip_asr import recognize_clip, resolve_clip_asr
from .recent_audio import prepare_recent_audio, resolve_tempo_tool


class AlignmentBusy(Exception):
    pass


class EpisodeNotFound(Exception):
    pass


class PodcastAlignmentService:
    def __init__(
        self,
        *,
        config: Settings = settings,
        adapter: RealtimeCaptionAdapter | None = None,
    ) -> None:
        self.config = config
        self.adapter = adapter
        self._active_users: set[str] = set()

    def alignment_profile(self) -> ResolvedCaptionProfile | None:
        return resolve_caption_profile(self.config, "podcast_alignment")

    def alignment_destination(self) -> tuple[str, str] | None:
        profile = self.alignment_profile()
        return profile.route.destination if profile and profile.route else None

    def clip_destination(self) -> tuple[str, str] | None:
        route = resolve_clip_asr(self.config)
        return route.destination if route else None

    def available(self) -> bool:
        return self.clip_destination() is not None

    def tempo_tool(self) -> str | None:
        return resolve_tempo_tool(self.config.TRANSCRIPTION_FFMPEG_PATH)

    @contextmanager
    def admission(self, user_id: str, *, clip: bool = False):
        """Bind one route and reserve capacity before accepting any PCM."""
        if clip:
            route = resolve_clip_asr(self.config)
            if route is None:
                raise VoiceError("provider_disabled")
            operation = partial(self.transcribe_recent, route=route)
        else:
            profile = self.alignment_profile()
            if profile is None:
                raise VoiceError("provider_disabled")
            operation = partial(self._align, route=profile)
        if user_id in self._active_users or len(self._active_users) >= 4:
            raise AlignmentBusy()
        self._active_users.add(user_id)
        try:
            yield operation
        finally:
            self._active_users.discard(user_id)

    async def align(
        self,
        *,
        user_id: str,
        episode_id: int,
        request: PodcastAlignmentRequest,
        session_factory: AsyncSessionFactory,
    ) -> PodcastAlignmentResponse:
        with self.admission(user_id) as operation:
            return await operation(episode_id, request, session_factory)

    async def _align(self, episode_id, request, session_factory, *, route):
        def response(status, revision, offset=None):
            return PodcastAlignmentResponse(
                status=status,
                transcript_revision=revision,
                offset_seconds=offset,
                media_start_seconds=request.media_start_seconds,
                media_end_seconds=request.media_end_seconds,
            )

        # Same authenticated shared-episode access as the podcast player bundle.
        # Return only plain values; no SQL session crosses the provider wait.
        async with open_async_session(session_factory) as db:
            row = (
                await db.execute(
                    select(
                        PodcastEpisode.transcript_revision,
                        PodcastEpisode.transcript_segments,
                    ).where(PodcastEpisode.id == episode_id)
                )
            ).first()
            if row is None:
                raise EpisodeNotFound()
            revision, segments = row
        if not segments:
            return response("transcript_unavailable", revision)
        if revision != request.transcript_revision:
            return response("transcript_changed", revision)

        pcm = base64.b64decode(request.pcm_base64, validate=True)
        duration = len(pcm) / 32_000
        try:
            words = await self._recognize(pcm, duration, route)
        except ProviderProtocolError:
            return response("invalid_timing", revision)
        scale = (request.media_end_seconds - request.media_start_seconds) / duration
        try:
            reference = [
                TimedText(
                    str(item["text"]),
                    float(item["start_time"]),
                    float(item["end_time"]),
                )
                for item in segments
            ]
        except (KeyError, TypeError, ValueError):
            return response("transcript_unavailable", revision)
        result = await run_in_threadpool(
            estimate_alignment,
            reference,
            words,
            media_start=request.media_start_seconds,
            media_seconds_per_audio_second=scale,
        )
        async with open_async_session(session_factory) as db:
            current_revision = await db.scalar(
                select(PodcastEpisode.transcript_revision).where(
                    PodcastEpisode.id == episode_id
                )
            )
        if current_revision is None:
            raise EpisodeNotFound()
        if current_revision != revision:
            return response("transcript_changed", current_revision)
        return response(result.status, revision, result.offset_seconds)

    async def transcribe_recent(
        self, episode_id, request, session_factory, *, route: AsrRoute
    ):
        # This read deliberately does not require or publish an episode transcript.
        async with open_async_session(session_factory) as db:
            exists = await db.scalar(
                select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id)
            )
        if exists is None:
            raise EpisodeNotFound()
        pcm = base64.b64decode(request.pcm_base64, validate=True)
        try:
            # Preparation and recognition share one deadline and admission slot.
            async with asyncio.timeout(60):
                if request.prepare_audio:
                    pcm = await prepare_recent_audio(
                        pcm,
                        media_duration=request.media_end_seconds
                        - request.media_start_seconds,
                        capture_stage=request.capture_stage,
                        ffmpeg=self.tempo_tool(),
                    )
                result = await recognize_clip(route, pcm)
        except TimeoutError as exc:
            raise VoiceError("provider_timeout") from exc
        from app.language_core import resolve_content_language

        return PodcastRecentTranscriptionResponse(
            content_language=resolve_content_language(
                getattr(result, "language", None), text=result.text
            ).content_language,
            text=result.text,
            timed_spans=result.timed_spans if request.prepare_audio else None,
            media_start_seconds=request.media_start_seconds,
            media_end_seconds=request.media_end_seconds,
            prepared_audio=PodcastPreparedAudio(
                pcm_base64=base64.b64encode(pcm).decode("ascii"),
                duration_seconds=len(pcm) / 32_000,
            )
            if request.prepare_audio
            else None,
        )

    async def _recognize(
        self, pcm: bytes, duration: float, profile: ResolvedCaptionProfile
    ) -> list[TimedText]:
        if profile.route is None:
            raise VoiceError("provider_disabled")
        authorize = partial(
            require_live_consent,
            ("podcast_alignment",),
            destination=profile.route.destination,
        )
        words = await recognize_timed_words(
            profile, pcm, duration, authorize=authorize, adapter=self.adapter
        )
        return [TimedText(w.text, w.start_time, w.end_time) for w in words]


podcast_alignment_service = PodcastAlignmentService()
