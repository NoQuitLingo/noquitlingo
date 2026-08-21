import asyncio
import base64
from types import SimpleNamespace

import pytest
from starlette.websockets import WebSocketDisconnect

from app.services.voice.realtime_conversation import legacy_gemini


class FakeLegacyWebSocket:
    def __init__(self, provider_output_sent: asyncio.Event):
        self._provider_output_sent = provider_output_sent
        self._receive_count = 0
        self.sent: list[dict[str, object]] = []
        self.close_calls = 0

    async def receive_json(self):
        self._receive_count += 1
        if self._receive_count == 1:
            return {
                "voiceName": "Puck",
                "systemInstruction": "Be a concise tutor.",
            }
        if self._receive_count == 2:
            return {
                "type": "audio",
                "data": base64.b64encode(b"legacy-audio").decode("ascii"),
                "mimeType": "audio/aac",
            }
        await asyncio.wait_for(self._provider_output_sent.wait(), timeout=1)
        raise WebSocketDisconnect(code=1000)

    async def send_json(self, payload):
        self.sent.append(payload)
        if payload.get("type") == "turnComplete":
            self._provider_output_sent.set()

    async def close(self):
        self.close_calls += 1


class FakeGeminiProvider:
    def __init__(self):
        self.received_audio: list[dict[str, object]] = []
        self._receive_calls = 0

    async def send_realtime_input(self, *, audio):
        self.received_audio.append(audio)

    def receive(self):
        async def stream():
            self._receive_calls += 1
            if self._receive_calls == 1:
                yield SimpleNamespace(
                    server_content=SimpleNamespace(
                        input_transcription=SimpleNamespace(text="Hello"),
                        output_transcription=SimpleNamespace(text="Hi there"),
                        model_turn=SimpleNamespace(
                            parts=[
                                SimpleNamespace(
                                    inline_data=SimpleNamespace(data=b"provider-audio")
                                )
                            ]
                        ),
                        turn_complete=True,
                        interrupted=False,
                    )
                )
            await asyncio.Event().wait()

        return stream()


class FakeConnectionManager:
    def __init__(self, provider):
        self.provider = provider
        self.connect_kwargs: dict[str, object] | None = None

    def connect(self, **kwargs):
        self.connect_kwargs = kwargs
        return self

    async def __aenter__(self):
        return self.provider

    async def __aexit__(self, exc_type, exc, traceback):
        return None


@pytest.mark.asyncio
async def test_legacy_mobile_bridge_preserves_recorded_audio_wire_contract(monkeypatch):
    provider_output_sent = asyncio.Event()
    websocket = FakeLegacyWebSocket(provider_output_sent)
    provider = FakeGeminiProvider()
    manager = FakeConnectionManager(provider)
    fake_client = SimpleNamespace(aio=SimpleNamespace(live=manager))
    monkeypatch.setattr(legacy_gemini.llm_service, "voice_client", fake_client)

    await asyncio.wait_for(
        legacy_gemini.LegacyGeminiConversationSession(websocket).run(),
        timeout=2,
    )

    assert provider.received_audio == [
        {"data": b"legacy-audio", "mime_type": "audio/aac"}
    ]
    assert manager.connect_kwargs is not None
    assert (
        manager.connect_kwargs["model"]
        == legacy_gemini.settings.GEMINI_VOICE_MODEL_NAME
    )
    live_config = manager.connect_kwargs["config"]
    assert live_config["realtime_input_config"] == {
        "automatic_activity_detection": {"disabled": False},
        "activity_handling": "START_OF_ACTIVITY_INTERRUPTS",
    }
    assert live_config["context_window_compression"] == {"sliding_window": {}}
    assert [message["type"] for message in websocket.sent] == [
        "server_ready",
        "transcript",
        "transcript",
        "audio",
        "turnComplete",
    ]
    assert websocket.sent[1] == {
        "type": "transcript",
        "text": "Hello",
        "isUser": True,
    }
    assert websocket.sent[2] == {
        "type": "transcript",
        "text": "Hi there",
        "isUser": False,
    }
    assert base64.b64decode(str(websocket.sent[3]["data"])) == b"provider-audio"
    assert websocket.close_calls == 1
