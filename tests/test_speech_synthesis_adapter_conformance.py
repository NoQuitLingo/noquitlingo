"""One service-level streaming/cancellation contract for all real adapters."""

import asyncio
from dataclasses import dataclass

import httpx
import pytest

from app.services.voice.speech_synthesis.base import (
    SynthesisControls,
    SynthesisRequest,
    VoiceSelection,
)
from app.services.voice.speech_synthesis.providers import edge as edge_provider
from app.services.voice.speech_synthesis.providers.deepgram import (
    DeepgramSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.edge import (
    EdgeSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.kitten import (
    KittenSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.remote_worker import (
    RemoteWorkerSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.registry import SpeechSynthesisRegistry
from app.services.voice.speech_synthesis.service import SpeechSynthesisService


class _TrackingEdgeEvents:
    def __init__(self) -> None:
        self.closed = False
        self._first = True
        self._blocked = asyncio.Event()

    def __aiter__(self):
        return self

    async def __anext__(self):
        if self._first:
            self._first = False
            return {"type": "audio", "data": b"edge-audio"}
        await self._blocked.wait()
        raise StopAsyncIteration

    async def aclose(self) -> None:
        self.closed = True


class _TrackingHttpStream(httpx.AsyncByteStream):
    def __init__(self, chunk: bytes) -> None:
        self.chunk = chunk
        self.closed = False
        self._blocked = asyncio.Event()

    async def __aiter__(self):
        yield self.chunk
        await self._blocked.wait()

    async def aclose(self) -> None:
        self.closed = True


@dataclass
class _AdapterCase:
    adapter: object
    upstream: object


@pytest.fixture(params=["edge", "deepgram", "kitten", "worker"])
def adapter_case(request, monkeypatch) -> _AdapterCase:
    if request.param == "edge":
        upstream = _TrackingEdgeEvents()

        class _Communicate:
            def __init__(self, *_args, **_kwargs) -> None:
                pass

            def stream(self):
                return upstream

        monkeypatch.setattr(edge_provider.edge_tts, "Communicate", _Communicate)
        return _AdapterCase(
            EdgeSpeechSynthesisAdapter(default_voice_id="test-voice"), upstream
        )

    upstream = _TrackingHttpStream(f"{request.param}-audio".encode())

    def handler(http_request: httpx.Request) -> httpx.Response:
        if http_request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "test-worker",
                    "engine_version": "test-engine-revision",
                    "model_id": "test-model",
                    "model_revision": "test-model-revision",
                    "capabilities": {
                        "voice_modes": ["default"],
                        "controls": [],
                        "output_formats": ["wav"],
                        "streams_audio": True,
                    },
                },
            )
        return httpx.Response(
            200,
            headers={
                "Content-Type": (
                    "audio/mpeg"
                    if request.param in {"deepgram", "kitten"}
                    else "audio/wav"
                )
            },
            stream=upstream,
        )

    client_factory = lambda: httpx.AsyncClient(  # noqa: E731
        transport=httpx.MockTransport(handler)
    )
    if request.param == "deepgram":
        adapter = DeepgramSpeechSynthesisAdapter(
            api_key="test-key",
            default_voice_id="test-voice",
            timeout_seconds=10,
            client_factory=client_factory,
        )
    elif request.param == "kitten":
        adapter = KittenSpeechSynthesisAdapter(
            api_key="test-key",
            default_voice_id="eleanor_en",
            timeout_seconds=10,
            client_factory=client_factory,
        )
    else:
        adapter = RemoteWorkerSpeechSynthesisAdapter(
            base_url="https://worker.test",
            api_key="test-key",
            expected_engine_id="test-worker",
            timeout_seconds=10,
            client_factory=client_factory,
        )
    return _AdapterCase(adapter, upstream)


@pytest.mark.asyncio
async def test_real_adapters_share_service_streaming_and_cancellation_contract(
    adapter_case: _AdapterCase,
):
    adapter = adapter_case.adapter
    service = SpeechSynthesisService(
        provider_id=adapter.provider_id,
        registry=SpeechSynthesisRegistry({adapter.provider_id: adapter}),
        max_text_chars=2000,
    )

    stream = await service.synthesize(
        SynthesisRequest(
            text="hello",
            language=None,
            voice=VoiceSelection(),
            controls=SynthesisControls(),
            output_format="auto",
        )
    )

    assert stream.info.provider_id == adapter.provider_id
    assert await anext(stream.chunks)
    await stream.chunks.aclose()
    assert adapter_case.upstream.closed is True
    await service.aclose()
