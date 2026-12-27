import asyncio
from collections.abc import AsyncIterator
import json

import httpx
import pytest
from fastapi import FastAPI
from starlette.requests import ClientDisconnect

from app.api.deps.auth import get_current_user_id
from app.api.routers.core.client_capabilities import router as capabilities_router
from app.api.routers.voice_interfaces import speech_synthesis
from app.api.security.auth_deps import AuthenticatedPrincipal, get_current_user
from app.app_factory import register_exception_handlers
from app.config import Settings
from app.services.voice.speech_synthesis.configured import (
    create_speech_synthesis_service,
)
from app.services.voice.speech_synthesis.base import (
    SynthesisAudioInfo,
    SynthesisCapabilities,
    SynthesisRequest,
    SynthesisStream,
)
from app.services.voice.speech_synthesis.errors import CapacityExhaustedError
from app.services.voice.speech_synthesis.providers.disabled import (
    DisabledSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.kitten import (
    KittenSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.registry import SpeechSynthesisRegistry
from app.services.voice.speech_synthesis.service import SpeechSynthesisService

pytestmark = pytest.mark.integration


async def _audio_chunks() -> AsyncIterator[bytes]:
    yield b"first-"
    yield b"second"


class _ApiAdapter:
    provider_id = "edge"

    async def aclose(self) -> None:
        return None

    async def capabilities(self) -> SynthesisCapabilities:
        return SynthesisCapabilities(
            voice_modes=frozenset({"default", "preset"}),
            controls=frozenset(),
            output_formats=frozenset({"mp3"}),
            streams_audio=True,
            accepted_languages=None,
        )

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio=None,
    ) -> SynthesisStream:
        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type="audio/mpeg",
                codec="mp3",
                sample_rate_hz=None,
                channels=None,
                provider_id=self.provider_id,
                engine_id="edge_tts",
                model_id=None,
            ),
            chunks=_audio_chunks(),
        )


class _DisconnectChunks:
    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.closed = False
        self._blocked = asyncio.Event()

    def __aiter__(self):
        return self

    async def __anext__(self):
        self.started.set()
        await self._blocked.wait()
        raise StopAsyncIteration

    async def aclose(self) -> None:
        # Real httpx/provider close paths yield to the event loop. Keeping this
        # await makes disconnect tests cover cleanup under active cancellation.
        await asyncio.sleep(0)
        self.closed = True


class _PcmAdapter(_ApiAdapter):
    async def synthesize(self, request, *, reference_audio=None):
        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type="audio/x-pcm",
                codec="pcm_s16le",
                sample_rate_hz=24000,
                channels=1,
                provider_id=self.provider_id,
                engine_id="streaming_pcm",
                model_id="model",
            ),
            chunks=_audio_chunks(),
        )


class _SendFailureChunks(_DisconnectChunks):
    def __init__(self) -> None:
        super().__init__()
        self._first = True

    async def __anext__(self):
        if self._first:
            self._first = False
            return b"first"
        return await super().__anext__()


class _DisconnectAdapter(_ApiAdapter):
    def __init__(self, chunks: _DisconnectChunks) -> None:
        self._chunks = chunks

    async def synthesize(self, request, *, reference_audio=None):
        return SynthesisStream(
            info=SynthesisAudioInfo(
                media_type="audio/mpeg",
                codec="mp3",
                sample_rate_hz=None,
                channels=None,
                provider_id=self.provider_id,
                engine_id="edge_tts",
                model_id=None,
            ),
            chunks=self._chunks,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("default_provider", "enabled", "status", "error"),
    [
        ("edge", frozenset({"deepgram"}), 200, None),
        ("edge", frozenset(), 503, "speech.synthesis.provider.not.configured"),
        ("disabled", frozenset({"deepgram"}), 503, "speech.synthesis.disabled"),
    ],
)
async def test_explicit_provider_is_allowlisted_and_does_not_change_server_default(
    default_provider, enabled, status, error
):
    class DeepgramAdapter(_ApiAdapter):
        provider_id = "deepgram"

    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(speech_synthesis.router)
    service = SpeechSynthesisService(
        provider_id=default_provider,
        registry=SpeechSynthesisRegistry(
            {
                "edge": _ApiAdapter(),
                "deepgram": DeepgramAdapter(),
                "disabled": DisabledSpeechSynthesisAdapter(),
            }
        ),
        max_text_chars=2000,
        enabled_provider_ids=enabled,
    )
    app.dependency_overrides[get_current_user_id] = lambda: "user-1"
    app.dependency_overrides[speech_synthesis.get_speech_synthesis_service] = lambda: (
        service
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/api/speech-synthesis", json={"text": "take care", "provider": "deepgram"}
        )
        assert response.status_code == status
        if error:
            assert response.json()["error"] == error
        else:
            assert response.headers["x-noquitlingo-synthesis-provider"] == "deepgram"
            assert response.content == b"first-second"
            default = await client.post("/api/speech-synthesis", json={"text": "hello"})
            assert default.headers["x-noquitlingo-synthesis-provider"] == "edge"
        invalid = await client.post(
            "/api/speech-synthesis",
            json={"text": "hello", "provider": "https://untrusted.example"},
        )
        assert invalid.status_code == 422


@pytest.mark.asyncio
async def test_post_speech_synthesis_streams_audio_without_content_length():
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(speech_synthesis.router)
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _ApiAdapter()}),
        max_text_chars=2000,
    )
    app.dependency_overrides[get_current_user_id] = lambda: "user-1"
    app.dependency_overrides[speech_synthesis.get_speech_synthesis_service] = lambda: (
        service
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/api/speech-synthesis",
            json={"text": "hello", "voice": {"mode": "default"}},
            headers={"Accept": "audio/*"},
        )

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.headers["x-accel-buffering"] == "no"
    assert response.headers["x-noquitlingo-synthesis-provider"] == "edge"
    assert len(response.headers["x-noquitlingo-synthesis-request-id"]) == 12
    assert "content-length" not in response.headers
    assert response.content == b"first-second"


@pytest.mark.asyncio
async def test_product_api_forwards_pcm_playback_metadata():
    response = await _post_with_service(
        SpeechSynthesisService(
            provider_id="edge",
            registry=SpeechSynthesisRegistry({"edge": _PcmAdapter()}),
            max_text_chars=2000,
        ),
        {"text": "hello"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/x-pcm"
    assert response.headers["x-noquitlingo-audio-sample-rate-hz"] == "24000"
    assert response.headers["x-noquitlingo-audio-channels"] == "1"


@pytest.mark.asyncio
async def test_product_api_closes_provider_stream_when_client_disconnects():
    chunks = _DisconnectChunks()
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _DisconnectAdapter(chunks)}),
        max_text_chars=2000,
    )
    response = await speech_synthesis.synthesize_speech(
        speech_synthesis.SpeechSynthesisRequestBody(text="hello"),
        user_id="user-1",
        service=service,
    )
    sent_messages = []

    async def receive():
        await chunks.started.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        sent_messages.append(message)

    scope = {
        "type": "http",
        # Starlette's pre-2.4 ASGI branch listens for http.disconnect. In 2.4+
        # servers signal disconnects as OSError from send instead.
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/speech-synthesis",
        "raw_path": b"/api/speech-synthesis",
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 1234),
        "server": ("test", 80),
        "root_path": "",
    }

    await asyncio.wait_for(response(scope, receive, send), timeout=1)

    assert sent_messages[0]["type"] == "http.response.start"
    assert chunks.closed is True


@pytest.mark.asyncio
async def test_product_api_closes_provider_stream_on_asgi_24_send_failure():
    chunks = _SendFailureChunks()
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _DisconnectAdapter(chunks)}),
        max_text_chars=2000,
    )
    response = await speech_synthesis.synthesize_speech(
        speech_synthesis.SpeechSynthesisRequestBody(text="hello"),
        user_id="user-1",
        service=service,
    )

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        if message["type"] == "http.response.body" and message.get("body"):
            raise OSError("client disconnected")

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/speech-synthesis",
        "raw_path": b"/api/speech-synthesis",
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 1234),
        "server": ("test", 80),
        "root_path": "",
    }

    with pytest.raises(ClientDisconnect):
        await response(scope, receive, send)

    assert chunks.closed is True


@pytest.mark.asyncio
async def test_product_api_closes_provider_stream_when_response_start_fails():
    chunks = _DisconnectChunks()
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _DisconnectAdapter(chunks)}),
        max_text_chars=2000,
    )
    response = await speech_synthesis.synthesize_speech(
        speech_synthesis.SpeechSynthesisRequestBody(text="hello"),
        user_id="user-1",
        service=service,
    )

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        if message["type"] == "http.response.start":
            raise OSError("client disconnected before response headers")

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/speech-synthesis",
        "raw_path": b"/api/speech-synthesis",
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 1234),
        "server": ("test", 80),
        "root_path": "",
    }

    with pytest.raises(ClientDisconnect):
        await response(scope, receive, send)

    assert chunks.closed is True


@pytest.mark.asyncio
async def test_speech_synthesis_diagnostics_never_log_text(caplog):
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _ApiAdapter()}),
        max_text_chars=2000,
    )
    private_text = "private diagnostic sentinel"

    with caplog.at_level("INFO", logger=speech_synthesis.__name__):
        response = await _post_with_service(service, {"text": private_text})

    assert response.status_code == 200
    diagnostics = "\n".join(caplog.messages)
    assert "status=completed" in diagnostics
    assert f"text_chars={len(private_text)}" in diagnostics
    assert "bytes_emitted=12" in diagnostics
    assert private_text not in diagnostics


async def _post_with_service(service, payload):
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(speech_synthesis.router)
    app.dependency_overrides[get_current_user_id] = lambda: "user-1"
    app.dependency_overrides[speech_synthesis.get_speech_synthesis_service] = lambda: (
        service
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.post("/api/speech-synthesis", json=payload)


@pytest.mark.asyncio
async def test_post_speech_synthesis_maps_capability_and_disabled_errors():
    edge_service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _ApiAdapter()}),
        max_text_chars=2000,
    )
    disabled_service = SpeechSynthesisService(
        provider_id="disabled",
        registry=SpeechSynthesisRegistry(
            {"disabled": DisabledSpeechSynthesisAdapter()}
        ),
        max_text_chars=2000,
    )

    unsupported = await _post_with_service(
        edge_service,
        {
            "text": "hello",
            "voice": {"mode": "design", "description": "A calm teacher"},
        },
    )
    disabled = await _post_with_service(disabled_service, {"text": "hello"})

    assert unsupported.status_code == 422
    assert unsupported.json()["error"] == "speech.synthesis.capability.unsupported"
    assert disabled.status_code == 503
    assert disabled.json()["error"] == "speech.synthesis.disabled"


@pytest.mark.asyncio
async def test_post_speech_synthesis_normalizes_schema_validation_errors():
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _ApiAdapter()}),
        max_text_chars=2000,
    )

    response = await _post_with_service(
        service,
        {
            "text": "hello",
            "controls": {"speaking_rate": 0},
            "unexpected": True,
        },
    )

    assert response.status_code == 422
    payload = response.json()
    assert payload == {
        "error": "speech.synthesis.request.invalid",
        "message": "The speech synthesis request is invalid.",
        "params": {},
        "retryable": False,
        "request_id": payload["request_id"],
    }
    assert payload["request_id"]


class _CapacityAdapter(_ApiAdapter):
    async def synthesize(self, request, *, reference_audio=None):
        raise CapacityExhaustedError(
            "Worker capacity is exhausted", retry_after_seconds=7
        )


@pytest.mark.asyncio
async def test_post_speech_synthesis_forwards_retry_after_for_capacity():
    service = SpeechSynthesisService(
        provider_id="edge",
        registry=SpeechSynthesisRegistry({"edge": _CapacityAdapter()}),
        max_text_chars=2000,
    )

    response = await _post_with_service(service, {"text": "hello"})

    assert response.status_code == 429
    assert response.headers["retry-after"] == "7"
    payload = response.json()
    assert payload["error"] == "speech.synthesis.capacity.exhausted"
    assert payload["retryable"] is True


def _discovery_app(service: SpeechSynthesisService) -> FastAPI:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(capabilities_router)
    app.include_router(speech_synthesis.router)
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedPrincipal(
        user_id=42, is_verified=True
    )
    app.dependency_overrides[speech_synthesis.get_speech_synthesis_service] = lambda: (
        service
    )
    return app


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("default", "enabled", "key", "worker_url", "worker_key", "providers"),
    [
        (
            "edge",
            ["deepgram", "worker"],
            "secret",
            "not-a-url",
            "private",
            ["edge", "deepgram"],
        ),
        (
            "deepgram",
            ["edge"],
            "secret",
            "http://127.0.0.1:8021",
            "",
            ["deepgram", "edge"],
        ),
        ("edge", ["deepgram", "worker"], "", "https://private.worker", "", ["edge"]),
        ("worker", [], "", "http://127.0.0.1:8021", "", ["worker"]),
        ("edge", ["worker"], "", "http://[::1", "", ["edge"]),
        ("edge", ["worker"], "", "http://localhost:99999", "", ["edge"]),
        ("deepgram", [], "", "not-a-url", "", []),
        (
            "disabled",
            ["edge", "deepgram", "worker"],
            "secret",
            "https://private.worker",
            "private",
            [],
        ),
    ],
)
async def test_provider_discovery_exposes_only_enabled_configured_ids(
    default, enabled, key, worker_url, worker_key, providers
):
    service = create_speech_synthesis_service(
        Settings(
            _env_file=None,
            SPEECH_SYNTHESIS_PROVIDER=default,
            SPEECH_SYNTHESIS_ENABLED_PROVIDERS=enabled,
            DEEPGRAM_API_KEY=key,
            SPEECH_SYNTHESIS_WORKER_URL=worker_url,
            SPEECH_SYNTHESIS_WORKER_API_KEY=worker_key,
        )
    )
    app = _discovery_app(service)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            response = await client.get("/api/client-capabilities")
        assert response.status_code == 200
        offer = response.json()["features"].get("speech_synthesis")
        if providers:
            assert offer == {
                "state": "available",
                "default_provider": default,
                "providers": providers,
            }
        else:
            assert offer is None
        assert worker_url not in response.text
    finally:
        await service.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("enabled", "key", "expected_status"),
    [(True, "synthetic", 200), (True, "", 503), (False, "synthetic", 503)],
)
async def test_kitten_server_choice_requires_allowlist_and_key(
    monkeypatch, enabled, key, expected_status
):
    upstream_calls = []

    def upstream(request):
        upstream_calls.append(
            (
                str(request.url),
                request.headers["Authorization"],
                json.loads(request.content),
            )
        )
        return httpx.Response(
            200, headers={"Content-Type": "audio/mpeg"}, content=b"kitten-audio"
        )

    monkeypatch.setattr(
        KittenSpeechSynthesisAdapter,
        "_create_client",
        lambda _self: httpx.AsyncClient(transport=httpx.MockTransport(upstream)),
    )
    service = create_speech_synthesis_service(
        Settings(
            _env_file=None,
            SPEECH_SYNTHESIS_PROVIDER="edge",
            SPEECH_SYNTHESIS_ENABLED_PROVIDERS="edge,deepgram,kitten"
            if enabled
            else "edge,deepgram",
            SPEECH_SYNTHESIS_DEFAULT_VOICE_ID="en-US-AriaNeural",
            KITTEN_TTS_API_KEY=key,
            DEEPGRAM_API_KEY="synthetic-deepgram",
        )
    )
    app = _discovery_app(service)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            providers = await client.get("/api/client-capabilities")
            response = await client.post(
                "/api/speech-synthesis", json={"text": "water", "provider": "kitten"}
            )
        assert providers.status_code == 200
        assert providers.json()["features"]["speech_synthesis"] == {
            "state": "available",
            "default_provider": "edge",
            "providers": (
                ["edge", "deepgram", "kitten"]
                if expected_status == 200
                else ["edge", "deepgram"]
            ),
        }
        assert response.status_code == expected_status
        if expected_status == 200:
            assert response.headers["x-noquitlingo-synthesis-provider"] == "kitten"
            assert response.headers["content-type"] == "audio/mpeg"
            assert response.content == b"kitten-audio"
            assert upstream_calls == [
                (
                    "https://api.kittenml.com/v1/audio/speech",
                    "Bearer synthetic",
                    {
                        "model": "kitten-tts-2-nano",
                        "input": "water",
                        "voice": "eleanor_en",
                        "response_format": "mp3",
                        "stream_format": "audio",
                        "language": "en",
                    },
                )
            ]
        else:
            assert (
                response.json()["error"] == "speech.synthesis.provider.not.configured"
            )
            assert upstream_calls == []
    finally:
        await service.aclose()


@pytest.mark.asyncio
async def test_provider_discovery_requires_authentication():
    app = FastAPI()
    app.include_router(capabilities_router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/client-capabilities")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_superseded_tts_routes_are_removed(client):
    legacy_tts = await client.get("/api/tts", params={"text": "hello"})
    voice_lab_tts = await client.post(
        "/api/voice-lab/tts",
        data={
            "provider": "deepgram",
            "text": "hello",
            "voice_id": "aura-asteria-en",
        },
    )
    context_audio = await client.get("/api/context/123/audio")

    assert legacy_tts.status_code == 404
    # The production app's catch-all static mount turns unknown non-GET paths
    # into 405; either status proves there is no callable API operation.
    assert voice_lab_tts.status_code in {404, 405}
    assert context_audio.status_code == 404
