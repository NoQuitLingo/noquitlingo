"""Bounded, ephemeral ASR of played PCM. No publisher fetch or transcript writes."""

import asyncio
import base64
from contextlib import contextmanager, suppress
from functools import partial
import uuid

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
from app.services.core.ai_consent import require_live_consent
from app.services.voice.realtime_caption.configured import resolve_named_fun_asr
from app.services.voice.realtime_caption.models import (
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    ResolvedFunAsrRoute,
)
from app.services.voice.realtime_caption.providers.fun_asr import (
    FunAsrRealtimeCaptionAdapter,
)
from app.services.voice.shared.errors import ProviderProtocolError, VoiceError
from app.services.voice.shared.profiles import ProviderSessionMetadata
from .alignment import TimedText, estimate_alignment
from .clip_asr import ClipAsrRoute, recognize_clip, resolve_clip_asr
from .recent_audio import prepare_recent_audio, resolve_tempo_tool


class AlignmentBusy(Exception):
    pass


class EpisodeNotFound(Exception):
    pass


class PodcastAlignmentService:
    def __init__(self, *, config: Settings = settings, adapter=None) -> None:
        self.config = config
        self.adapter = adapter or FunAsrRealtimeCaptionAdapter(
            include_word_timing=True, consent_bound=True
        )
        self._active_users: set[str] = set()

    def _alignment_route(self) -> ResolvedFunAsrRoute:
        if self.config.PODCAST_ALIGNMENT_ENABLED and (
            route := resolve_named_fun_asr(self.config, "podcast_alignment")
        ):
            return route
        raise VoiceError("provider_disabled")

    def alignment_destination(self) -> tuple[str, str] | None:
        try:
            return self._alignment_route().settings.destination
        except VoiceError:
            return None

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
            operation = partial(self._align, route=self._alignment_route())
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
        self, episode_id, request, session_factory, *, route: ClipAsrRoute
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
        self, pcm: bytes, duration: float, route: ResolvedFunAsrRoute
    ) -> list[TimedText]:
        identity = uuid.uuid4().hex
        session = None
        tasks = ()

        async def authorize():
            await require_live_consent(
                ("podcast_alignment",), destination=route.settings.destination
            )

        try:
            async with asyncio.timeout(60):
                from app.services.usage.live import open_metered_session

                session = await open_metered_session(
                    "audio_transcription",
                    self.adapter,
                    route.settings,
                    ProviderSessionMetadata(
                        identity,
                        identity,
                        "",
                        route.id,
                        route.secret_ref,
                        before_buffered_audio_send=authorize,
                    ),
                    max_seconds=max(1, int(duration + 0.999)),
                    before_open=authorize,
                )

                async def send():
                    # The adapter's callback covers handshake waits, not
                    # subsequent frames on a started session.
                    for start in range(0, len(pcm), 3200):
                        await authorize()
                        await session.send_audio(pcm[start : start + 3200])
                    await authorize()
                    await session.finish_input()

                async def receive():
                    words = []
                    text_length = 0
                    previous_end = 0.0
                    async for event in session.events():
                        if isinstance(event, CaptionTranscriptFinal):
                            text_length += len(event.text.strip())
                            if text_length > 20_000:
                                raise ProviderProtocolError("Transcript too long")
                            if not event.words:
                                raise ProviderProtocolError("Missing timing")
                            for word in event.words:
                                # Allow a clipped last word, not overlapping times
                                # or a start outside the captured window.
                                if (
                                    word.start_time < previous_end
                                    or word.start_time >= duration
                                    or word.end_time > duration + 1
                                ):
                                    raise ProviderProtocolError(
                                        "Timing outside captured window"
                                    )
                                end = min(duration, word.end_time)
                                words.append(TimedText(word.text, word.start_time, end))
                                previous_end = end
                            if len(words) > 2_000:
                                raise ProviderProtocolError("Too many timing tokens")
                        elif isinstance(event, CaptionProviderTerminal):
                            return words
                    raise ProviderProtocolError("Recognition did not finish")

                # If permission changes while sending, don't wait for a terminal
                # event the provider cannot send without the rest of the audio.
                tasks = (asyncio.create_task(send()), asyncio.create_task(receive()))
                _, words = await asyncio.gather(*tasks)
                return words
        except TimeoutError as exc:
            raise VoiceError("provider_timeout") from exc
        finally:
            for task in tasks:
                task.cancel()
            for task in tasks:
                with suppress(asyncio.CancelledError, Exception):
                    await task
            if session is not None:
                await session.close()


podcast_alignment_service = PodcastAlignmentService()
