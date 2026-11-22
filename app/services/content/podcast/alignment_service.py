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
from app.services.core.observability import ApplicationError
from app.services.voice.realtime_caption.configured import (
    FUN_ASR_PROVIDER,
    legacy_fun_asr_settings,
    resolve_named_fun_asr,
)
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
from .recent_audio import prepare_recent_audio, resolve_tempo_tool


class AlignmentBusy(Exception):
    pass


class EpisodeNotFound(Exception):
    pass


class PodcastAlignmentService:
    def __init__(self, *, config: Settings = settings, adapter=None) -> None:
        self.config = config
        self.adapter = adapter or FunAsrRealtimeCaptionAdapter(include_word_timing=True)
        self.text_adapter = adapter or FunAsrRealtimeCaptionAdapter(consent_bound=True)
        self._active_users: set[str] = set()

    def _resolve_route(self, *, clip: bool) -> ResolvedFunAsrRoute:
        config = self.config
        if not config.PODCAST_ALIGNMENT_ENABLED:
            raise VoiceError("provider_disabled")
        if (
            clip
            and (route := resolve_named_fun_asr(config, "podcast_clip")) is not None
        ):
            from app.services.usage.runtime import get_usage_runtime

            runtime = get_usage_runtime()
            if runtime.hosted:
                endpoint, model = route.settings.destination
                runtime.profile(
                    "audio_transcription",
                    provider=FUN_ASR_PROVIDER,
                    endpoint=endpoint,
                    protocol="live_session",
                    model=model,
                )
            return route
        if (
            FUN_ASR_PROVIDER not in config.REALTIME_CAPTION_ENABLED_PROVIDERS
            or config.FUN_ASR_REALTIME_FORMAT != "pcm"
        ):
            raise VoiceError("provider_disabled")
        return ResolvedFunAsrRoute(
            id="podcast-recent-transcription" if clip else "podcast-alignment",
            secret_ref="dashscope-api-key",
            settings=legacy_fun_asr_settings(config),
        )

    def clip_destination(self) -> tuple[str, str] | None:
        try:
            return self._resolve_route(clip=True).settings.destination
        except (VoiceError, ApplicationError):
            return None

    def available(self) -> bool:
        return self.clip_destination() is not None

    def tempo_tool(self) -> str | None:
        return resolve_tempo_tool(self.config.TRANSCRIPTION_FFMPEG_PATH)

    @contextmanager
    def admission(self, user_id: str, *, clip: bool = False):
        """Bind one route and reserve capacity before accepting any PCM."""
        route = self._resolve_route(clip=clip)
        if user_id in self._active_users or len(self._active_users) >= 4:
            raise AlignmentBusy()
        self._active_users.add(user_id)
        try:
            operation = self.transcribe_recent if clip else self._align
            yield partial(operation, route=route)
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

    async def transcribe_recent(self, episode_id, request, session_factory, *, route):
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
                text, _ = await self._recognize_audio(
                    pcm, len(pcm) / 32_000, route, require_word_timing=False
                )
        except TimeoutError as exc:
            raise VoiceError("provider_timeout") from exc
        return PodcastRecentTranscriptionResponse(
            text=text,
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
        _, words = await self._recognize_audio(
            pcm, duration, route, require_word_timing=True
        )
        return words

    async def _recognize_audio(
        self,
        pcm: bytes,
        duration: float,
        route: ResolvedFunAsrRoute,
        *,
        require_word_timing: bool,
    ) -> tuple[str, list[TimedText]]:
        provider_settings = route.settings
        identity = uuid.uuid4().hex
        session = None
        sender = None
        try:
            async with asyncio.timeout(60):
                from app.services.core.ai_consent import require_live_consent
                from app.services.usage.live import open_metered_session

                async def check_clip():
                    await require_live_consent(
                        ("clip",),
                        destination=provider_settings.destination,
                    )

                # Automatic alignment is not offered by the HTTP API; the
                # word-timing recognizer is retained separately for that work.
                before_open = None if require_word_timing else check_clip
                if before_open is not None:
                    await before_open()
                session = await open_metered_session(
                    "audio_transcription",
                    self.adapter if require_word_timing else self.text_adapter,
                    provider_settings,
                    ProviderSessionMetadata(
                        identity,
                        identity,
                        "",
                        route.id,
                        route.secret_ref,
                    ),
                    max_seconds=max(1, int(duration + 0.999)),
                    before_open=before_open,
                )

                # Clip open includes the provider's task-ready acknowledgement.
                # A revocation during it must not send PCM.
                if before_open is not None:
                    await before_open()

                async def send():
                    for start in range(0, len(pcm), 3200):
                        await session.send_audio(pcm[start : start + 3200])
                        await asyncio.sleep(0)
                    await session.finish_input()

                sender = asyncio.create_task(send())
                words = []
                texts: list[str] = []
                previous_end = 0.0
                async for event in session.events():
                    if isinstance(event, CaptionTranscriptFinal):
                        texts.append(event.text.strip())
                        if len(texts) > 2048 or sum(map(len, texts)) > 20_000:
                            raise ProviderProtocolError("Transcript too long")
                        if not require_word_timing:
                            continue
                        if not event.words:
                            raise ProviderProtocolError("Missing timing")
                        for word in event.words:
                            # A clipped last word can slightly overhang the
                            # window; no out-of-window starts or overlapping times.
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
                        await sender
                        return " ".join(part for part in texts if part), words
                raise ProviderProtocolError("Recognition did not finish")
        except TimeoutError as exc:
            raise VoiceError("provider_timeout") from exc
        finally:
            if sender is not None:
                sender.cancel()
                with suppress(asyncio.CancelledError, Exception):
                    await sender
            if session is not None:
                await session.close()


podcast_alignment_service = PodcastAlignmentService()
