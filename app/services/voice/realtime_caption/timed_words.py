"""Recognize final words relative to a bounded input window; never infer timing."""

import asyncio
from collections.abc import Awaitable, Callable
from contextlib import suppress
import math

from app.services.usage.live import open_metered_session
from app.services.voice.shared.errors import ProviderProtocolError, VoiceError
from app.services.voice.shared.ids import new_caption_session_id, new_trace_id
from app.services.voice.shared.profiles import ProviderSessionMetadata

from .models import (
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionWord,
    RealtimeCaptionAdapter,
    RealtimeCaptionProviderSession,
    ResolvedCaptionProfile,
)
from .providers import FunAsrRealtimeCaptionAdapter


async def _final_words(
    session: RealtimeCaptionProviderSession, duration: float
) -> list[CaptionWord]:
    words = []
    text_length = 0
    previous_end = 0.0
    async for event in session.events():
        if isinstance(event, CaptionProviderTerminal):
            return words
        if not isinstance(event, CaptionTranscriptFinal):
            continue
        text_length += len(event.text.strip())
        if text_length > 20_000 or len(words) + len(event.words) > 2_000:
            raise ProviderProtocolError("Transcript too long")
        if not event.words:
            raise ProviderProtocolError("Missing timing")
        for word in event.words:
            # Only a clipped last word may extend beyond this captured window.
            if not (
                previous_end <= word.start_time < duration
                and word.start_time <= word.end_time <= duration + 1
            ):
                raise ProviderProtocolError("Timing outside captured window")
            previous_end = min(duration, word.end_time)
            words.append(CaptionWord(word.text, word.start_time, previous_end))
    raise ProviderProtocolError("Recognition did not finish")


async def recognize_timed_words(
    profile: ResolvedCaptionProfile,
    pcm: bytes,
    duration: float,
    *,
    authorize: Callable[[], Awaitable[None]],
    adapter: RealtimeCaptionAdapter | None = None,
) -> list[CaptionWord]:
    if (
        profile.route is None
        or profile.route.feature != "podcast_alignment"
        or profile.provider_id != FunAsrRealtimeCaptionAdapter.provider_id
        or profile.route.destination != profile.settings.destination
    ):
        raise VoiceError("provider_disabled")
    if adapter is None:
        adapter = FunAsrRealtimeCaptionAdapter(
            include_word_timing=True, consent_bound=True
        )

    session = None
    tasks = ()
    try:
        async with asyncio.timeout(60):
            session = await open_metered_session(
                "audio_transcription",
                adapter,
                profile.settings,
                ProviderSessionMetadata(
                    new_caption_session_id(),
                    new_trace_id(),
                    "",
                    profile.id,
                    profile.secret_ref,
                    before_buffered_audio_send=authorize,
                ),
                max_seconds=max(1, math.ceil(duration)),
                before_open=authorize,
            )

            async def send() -> None:
                # The adapter rechecks after handshake waits. Once started, each
                # new frame and finalization still require the initiating grant.
                for start in range(0, len(pcm), 3200):
                    await authorize()
                    await session.send_audio(pcm[start : start + 3200])
                await authorize()
                await session.finish_input()

            # A denied sender cannot produce a terminal event for the receiver.
            tasks = (
                asyncio.create_task(send()),
                asyncio.create_task(_final_words(session, duration)),
            )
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
