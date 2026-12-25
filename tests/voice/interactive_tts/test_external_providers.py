"""Opt-in live smoke tests for admitted interactive-TTS providers."""

import asyncio
import os

import pytest

from app.config import settings as app_settings
from app.services.voice.shared.errors import VoiceError
from app.services.voice.speech_synthesis.interactive.deepgram_flux import (
    DeepgramFluxTTSAdapter,
)
from app.services.voice.speech_synthesis.interactive.models import (
    CancellationSignal,
    DeepgramFluxTTSSettings,
    InteractiveTTSUtterance,
    ProviderSessionMetadata,
    QwenRegion,
    QwenTTSRealtimeSettings,
)
from app.services.voice.speech_synthesis.interactive.qwen_tts import (
    QwenTTSRealtimeAdapter,
)

pytestmark = pytest.mark.external


def require_live_provider(provider: str) -> None:
    if os.getenv("RUN_INTERACTIVE_TTS_EXTERNAL") != "1":
        pytest.skip("Set RUN_INTERACTIVE_TTS_EXTERNAL=1 to call live TTS providers")
    if provider == "qwen" and not app_settings.DASHSCOPE_API_KEY.strip():
        pytest.skip("DASHSCOPE_API_KEY is not configured")
    if provider == "deepgram" and not app_settings.DEEPGRAM_API_KEY.strip():
        pytest.skip("DEEPGRAM_API_KEY is not configured")


def metadata(profile_id: str) -> ProviderSessionMetadata:
    return ProviderSessionMetadata(
        session_id="external-smoke-session",
        trace_id="external-smoke-trace",
        user_id="external-smoke-user",
        profile_id=profile_id,
        secret_ref="external-smoke-env",
    )


def request(index: int) -> InteractiveTTSUtterance:
    return InteractiveTTSUtterance(
        internal_utterance_id=f"external-smoke-{index}",
        trace_id=f"external-smoke-trace-{index}",
        locale="en-US",
    )


async def chunks(*values: str):
    for value in values:
        yield value
        await asyncio.sleep(0.1)


async def one_chunk_then_wait(value: str):
    yield value
    await asyncio.Event().wait()


async def collect_audio(session, index: int, values: tuple[str, ...]) -> bytes:
    cancellation = CancellationSignal.create()
    parts = []
    async with asyncio.timeout(30):
        async for part in session.stream_utterance(
            request(index),
            chunks(*values),
            cancellation,
        ):
            parts.append(part)
    audio = b"".join(parts)
    assert audio
    assert len(audio) % 2 == 0
    return audio


@pytest.mark.asyncio
async def test_qwen_live_short_multichunk_interrupt_and_second_utterance():
    require_live_provider("qwen")
    adapter = QwenTTSRealtimeAdapter(
        api_key=app_settings.DASHSCOPE_API_KEY,
        proxy_url=app_settings.PROXY_URL,
        verify_ssl=app_settings.OUTBOUND_SSL_VERIFY,
    )
    session = await adapter.open(
        QwenTTSRealtimeSettings(
            region=QwenRegion(app_settings.QWEN_TTS_REALTIME_REGION),
            workspace_id=app_settings.QWEN_TTS_REALTIME_WORKSPACE_ID or None,
            model=app_settings.QWEN_TTS_REALTIME_MODEL,
            voice=app_settings.QWEN_TTS_REALTIME_VOICE,
        ),
        metadata("qwen-external"),
    )
    try:
        await collect_audio(session, 1, ("Hello from NoQuitLingo.",))
        await collect_audio(session, 2, ("This arrives ", "in several chunks."))

        cancellation = CancellationSignal.create()
        received = 0
        async with asyncio.timeout(30):
            async for part in session.stream_utterance(
                request(3),
                one_chunk_then_wait("Please interrupt this sentence."),
                cancellation,
            ):
                received += len(part)
                cancellation.cancel("external_smoke_interrupt")
        assert received > 0

        await collect_audio(session, 4, ("A clean second utterance.",))
    finally:
        await session.close()


@pytest.mark.asyncio
async def test_deepgram_live_short_multichunk_interrupt_and_reuse():
    require_live_provider("deepgram")
    adapter = DeepgramFluxTTSAdapter(
        api_key=app_settings.DEEPGRAM_API_KEY,
        proxy_url=app_settings.PROXY_URL,
        verify_ssl=app_settings.OUTBOUND_SSL_VERIFY,
    )
    session = await adapter.open(
        DeepgramFluxTTSSettings(model=app_settings.DEEPGRAM_FLUX_TTS_MODEL),
        metadata("deepgram-external"),
    )
    try:
        await collect_audio(session, 1, ("Hello from NoQuitLingo.",))
        await collect_audio(session, 2, ("This arrives ", "in several chunks."))

        cancellation = CancellationSignal.create()
        received = 0
        # Flux may buffer a short partial turn until Flush. Finish the text stream,
        # then interrupt as soon as post-Flush audio starts arriving.
        async with asyncio.timeout(30):
            async for part in session.stream_utterance(
                request(3),
                chunks(
                    "Please interrupt this deliberately long sentence while it is still ",
                    "being generated so the remaining words should be cancelled.",
                ),
                cancellation,
            ):
                received += len(part)
                cancellation.cancel("external_smoke_interrupt")
        assert received > 0

        await collect_audio(session, 4, ("A clean reused connection.",))
    finally:
        await session.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["qwen", "deepgram"])
async def test_live_invalid_credentials_are_sanitized(provider: str):
    if os.getenv("RUN_INTERACTIVE_TTS_INVALID_CREDENTIAL_TESTS") != "1":
        pytest.skip(
            "Set RUN_INTERACTIVE_TTS_INVALID_CREDENTIAL_TESTS=1 in an isolated environment"
        )

    if provider == "qwen":
        adapter = QwenTTSRealtimeAdapter(api_key="invalid-interactive-smoke-key")
        session = await adapter.open(
            QwenTTSRealtimeSettings(
                region=QwenRegion.CHINA,
                workspace_id=None,
                model=app_settings.QWEN_TTS_REALTIME_MODEL,
                voice=app_settings.QWEN_TTS_REALTIME_VOICE,
            ),
            metadata("invalid-qwen"),
        )
    else:
        adapter = DeepgramFluxTTSAdapter(api_key="invalid-interactive-smoke-key")
        session = await adapter.open(
            DeepgramFluxTTSSettings(model=app_settings.DEEPGRAM_FLUX_TTS_MODEL),
            metadata("invalid-deepgram"),
        )

    try:
        with pytest.raises(VoiceError) as exc_info:
            await collect_audio(session, 1, ("This request must fail.",))
        assert exc_info.value.code in {
            "provider_auth_failed",
            "provider_unavailable",
        }
        assert "invalid-interactive-smoke-key" not in exc_info.value.safe_message
    finally:
        await session.close()
