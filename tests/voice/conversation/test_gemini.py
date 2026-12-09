from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from google.genai import types

from app.config import Settings
from app.services.voice.realtime_conversation.configured import (
    ConfiguredConversationProfileResolver,
)
from app.services.voice.realtime_conversation.gemini import (
    GeminiConversationAdapter,
    _normalize_server_message,
    build_gemini_live_config,
)
from app.services.voice.realtime_conversation.models import (
    ConversationAudioChunk,
    ConversationResponseTerminal,
    ConversationTranscriptDelta,
    GeminiConversationSettings,
)
from app.services.voice.shared.errors import ProviderProtocolError
from app.services.voice.shared.profiles import ProviderSessionMetadata


class FakeGeminiSession:
    def __init__(self):
        self.sent = []
        self.closed = False

    async def send_realtime_input(self, **kwargs):
        self.sent.append(kwargs)

    def receive(self):
        async def empty():
            if False:
                yield None

        return empty()

    async def close(self):
        self.closed = True


class FakeConnectionManager:
    def __init__(self, session=None, error=None):
        self.session = session
        self.error = error
        self.exited = 0

    async def __aenter__(self):
        if self.error:
            raise self.error
        return self.session

    async def __aexit__(self, *_args):
        self.exited += 1


def settings():
    return GeminiConversationSettings(
        model="gemini-test",
        voice_name="Puck",
        system_instruction="Be helpful.",
    )


def metadata():
    return ProviderSessionMetadata(
        session_id="conv_s_test",
        trace_id="trace",
        user_id="user-1",
        profile_id="profile-1",
        secret_ref="gemini-secret-ref",
    )


@pytest.mark.asyncio
async def test_gemini_maps_audio_end_interrupt_and_idempotent_close():
    upstream = FakeGeminiSession()
    manager = FakeConnectionManager(upstream)
    adapter = GeminiConversationAdapter(
        client=None,
        connect_factory=lambda _settings: manager,
    )
    session = await adapter.open(settings(), metadata())

    await session.send_audio(b"\x01\x00")
    await session.finish_input()
    await session.interrupt(played_output_ms=120)
    await session.close()
    await session.close()

    assert upstream.sent == [
        {
            "audio": {
                "data": b"\x01\x00",
                "mime_type": "audio/pcm;rate=16000",
            }
        },
        {"audio_stream_end": True},
    ]
    assert manager.exited == 1


@pytest.mark.asyncio
async def test_default_gemini_model_connects_in_fast_mode(monkeypatch):
    monkeypatch.delenv("GEMINI_VOICE_MODEL_NAME", raising=False)
    config = Settings(_env_file=None, GEMINI_API_KEY="test-key")
    profile = ConfiguredConversationProfileResolver(config).resolve(
        "user-1", None, None
    )
    connect = Mock(return_value=FakeConnectionManager(FakeGeminiSession()))
    client = SimpleNamespace(aio=SimpleNamespace(live=SimpleNamespace(connect=connect)))

    session = await GeminiConversationAdapter(client=client).open(
        profile.settings, metadata()
    )
    await session.close()

    assert connect.call_count == 1
    assert connect.call_args.kwargs["model"] == "gemini-4-live"
    parsed = types.LiveConnectConfig.model_validate(connect.call_args.kwargs["config"])
    assert "thinking_config" not in parsed.model_fields_set


def test_gemini_live_config_matches_latest_sdk_and_automatic_vad_contract():
    config = build_gemini_live_config(settings())

    parsed = types.LiveConnectConfig.model_validate(config)

    assert parsed.realtime_input_config is not None
    assert parsed.realtime_input_config.automatic_activity_detection is not None
    assert parsed.realtime_input_config.automatic_activity_detection.disabled is False
    assert (
        parsed.realtime_input_config.activity_handling
        == types.ActivityHandling.START_OF_ACTIVITY_INTERRUPTS
    )
    assert parsed.context_window_compression is not None
    assert parsed.context_window_compression.sliding_window is not None


def test_gemini_normalizes_transcripts_pcm_and_terminal_status():
    part = SimpleNamespace(
        inline_data=SimpleNamespace(data=b"\x01\x00"),
        text="duplicate model text",
        thought=False,
    )
    response = SimpleNamespace(
        server_content=SimpleNamespace(
            input_transcription=SimpleNamespace(text="user words"),
            output_transcription=SimpleNamespace(text="assistant words"),
            model_turn=SimpleNamespace(parts=[part]),
            interrupted=False,
            turn_complete=True,
        )
    )

    assert _normalize_server_message(response) == [
        ConversationTranscriptDelta(role="user", text="user words"),
        ConversationTranscriptDelta(role="assistant", text="assistant words"),
        ConversationAudioChunk(b"\x01\x00"),
        ConversationResponseTerminal(status="completed"),
    ]


@pytest.mark.asyncio
async def test_gemini_open_error_does_not_expose_provider_message():
    manager = FakeConnectionManager(error=RuntimeError("secret-provider-payload"))
    adapter = GeminiConversationAdapter(
        client=None,
        connect_factory=lambda _settings: manager,
    )

    with pytest.raises(ProviderProtocolError) as exc_info:
        await adapter.open(settings(), metadata())

    assert "secret-provider-payload" not in str(exc_info.value)
