import json

import httpx
import pytest

from app.services.voice.speech_synthesis.base import (
    SynthesisControls,
    SynthesisRequest,
    VoiceSelection,
)
from app.services.voice.speech_synthesis.errors import (
    CapacityExhaustedError,
    ProviderNotConfiguredError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    SpeechSynthesisError,
    SynthesisDisabledError,
)
from app.services.voice.speech_synthesis.providers.disabled import (
    DisabledSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.edge import (
    EdgeSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.deepgram import (
    DeepgramSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.kitten import (
    KittenSpeechSynthesisAdapter,
)


@pytest.mark.asyncio
async def test_provider_override_uses_its_own_default_voice(monkeypatch):
    from app.config import Settings
    from app.models.voice.speech_synthesis_schemas import SpeechSynthesisRequestBody
    from app.services.voice.speech_synthesis.configured import (
        create_speech_synthesis_service,
    )

    models = []

    def handle(request):
        models.append(request.url.params["model"])
        return httpx.Response(
            200, content=b"audio", headers={"content-type": "audio/mpeg"}
        )

    monkeypatch.setattr(
        DeepgramSpeechSynthesisAdapter,
        "_create_client",
        lambda _self: httpx.AsyncClient(transport=httpx.MockTransport(handle)),
    )
    config = Settings(
        _env_file=None,
        SPEECH_SYNTHESIS_PROVIDER="edge",
        SPEECH_SYNTHESIS_DEFAULT_VOICE_ID="en-US-AriaNeural",
        SPEECH_SYNTHESIS_ENABLED_PROVIDERS=["deepgram"],
        DEEPGRAM_API_KEY="test-key",
    )
    service = create_speech_synthesis_service(config)
    try:
        stream = await service.synthesize(
            SpeechSynthesisRequestBody(text="hello").to_domain(),
            provider_id="deepgram",
        )
        assert b"".join([chunk async for chunk in stream.chunks]) == b"audio"
        await stream.aclose()
        assert models == ["aura-asteria-en"]
    finally:
        await service.aclose()


@pytest.mark.parametrize(
    "value",
    [
        "edge,deepgram,kitten",
        '["edge","deepgram","kitten"]',
        ["edge", "deepgram", "kitten"],
    ],
)
def test_enabled_speech_provider_configuration_accepts_safe_ids_only(value):
    from app.config import Settings
    from pydantic import ValidationError

    assert Settings(
        _env_file=None, SPEECH_SYNTHESIS_ENABLED_PROVIDERS=value
    ).SPEECH_SYNTHESIS_ENABLED_PROVIDERS == ["edge", "deepgram", "kitten"]
    with pytest.raises(ValidationError):
        Settings(
            _env_file=None,
            SPEECH_SYNTHESIS_ENABLED_PROVIDERS="https://untrusted.example",
        )


class _TwoChunkStream(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"deepgram-"
        yield b"audio"


class _CloseTrackingStream(httpx.AsyncByteStream):
    def __init__(self) -> None:
        self.closed = False

    async def __aiter__(self):
        yield b"first"
        yield b"second"

    async def aclose(self) -> None:
        self.closed = True


def _kitten_adapter(handler):
    return KittenSpeechSynthesisAdapter(
        api_key="synthetic-key",
        default_voice_id="eleanor_en",
        timeout_seconds=5,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )


@pytest.mark.asyncio
async def test_kitten_follows_audio_continuation_without_reposting():
    requests = []
    continuation = _CloseTrackingStream()

    def handler(request):
        requests.append(request)
        if request.method == "POST":
            return httpx.Response(
                303, headers={"Location": "/continue/file"}, stream=continuation
            )
        return httpx.Response(
            200, headers={"Content-Type": "audio/wav"}, content=b"wav"
        )

    adapter = _kitten_adapter(handler)
    try:
        stream = await adapter.synthesize(
            SynthesisRequest(
                "water", None, VoiceSelection(), SynthesisControls(), "wav"
            )
        )
        assert stream.info.media_type == "audio/wav"
        assert b"".join([chunk async for chunk in stream.chunks]) == b"wav"
        assert [(r.method, str(r.url)) for r in requests] == [
            ("POST", "https://api.kittenml.com/v1/audio/speech"),
            ("GET", "https://api.kittenml.com/continue/file"),
        ]
        assert json.loads(requests[0].content)["response_format"] == "wav"
        assert requests[1].content == b""
        assert requests[1].headers["Authorization"] == "Bearer synthetic-key"
        assert continuation.closed
        await stream.aclose()
    finally:
        await adapter.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "location"),
    [
        (303, "https://untrusted.example/result"),
        (307, "/would-repeat-post"),
    ],
)
async def test_kitten_refuses_unsafe_continuations(status, location):
    requests = []
    upstream = _CloseTrackingStream()

    def handler(request):
        requests.append(request)
        return httpx.Response(status, headers={"Location": location}, stream=upstream)

    adapter = _kitten_adapter(handler)
    try:
        with pytest.raises(
            ProviderUnavailableError, match="unusable speech continuation"
        ):
            await adapter.synthesize(
                SynthesisRequest("water", None, VoiceSelection(), SynthesisControls())
            )
        assert [r.method for r in requests] == ["POST"]
        assert upstream.closed
    finally:
        await adapter.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "error_type", "retry_after"),
    [
        (402, ProviderNotConfiguredError, None),
        (429, CapacityExhaustedError, 1),
        (200, ProviderUnavailableError, None),
    ],
)
async def test_kitten_does_not_stream_private_error_bodies(
    status, error_type, retry_after
):
    upstream = _CloseTrackingStream()
    adapter = _kitten_adapter(
        lambda _request: httpx.Response(
            status,
            headers={"Content-Type": "application/json", "Retry-After": "1"},
            stream=upstream,
        )
    )
    try:
        with pytest.raises(error_type) as error:
            await adapter.synthesize(
                SynthesisRequest("water", None, VoiceSelection(), SynthesisControls())
            )
        assert error.value.retry_after_seconds == retry_after
        assert upstream.closed
    finally:
        await adapter.aclose()


@pytest.mark.asyncio
async def test_edge_adapter_forwards_only_incremental_audio_events(monkeypatch):
    captured: dict[str, str] = {}

    class _Communicate:
        def __init__(self, text: str, voice: str) -> None:
            captured.update(text=text, voice=voice)

        async def stream(self):
            yield {"type": "metadata", "data": b"ignored"}
            yield {"type": "audio", "data": b"first"}
            yield {"type": "audio", "data": b"second"}

    monkeypatch.setattr(
        "app.services.voice.speech_synthesis.providers.edge.edge_tts.Communicate",
        _Communicate,
    )
    adapter = EdgeSpeechSynthesisAdapter(default_voice_id="edge-default")
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="auto",
    )

    stream = await adapter.synthesize(synthesis_request)

    assert captured == {"text": "hello", "voice": "edge-default"}
    assert stream.info.media_type == "audio/mpeg"
    assert [chunk async for chunk in stream.chunks] == [b"first", b"second"]


@pytest.mark.asyncio
async def test_edge_adapter_closes_upstream_stream_when_consumer_cancels(monkeypatch):
    class _Events:
        def __init__(self) -> None:
            self._events = iter(
                [
                    {"type": "audio", "data": b"first"},
                    {"type": "audio", "data": b"second"},
                ]
            )
            self.closed = False

        def __aiter__(self):
            return self

        async def __anext__(self):
            try:
                return next(self._events)
            except StopIteration as exc:
                raise StopAsyncIteration from exc

        async def aclose(self) -> None:
            self.closed = True

    events = _Events()

    class _Communicate:
        def __init__(self, text: str, voice: str) -> None:
            pass

        def stream(self):
            return events

    monkeypatch.setattr(
        "app.services.voice.speech_synthesis.providers.edge.edge_tts.Communicate",
        _Communicate,
    )
    adapter = EdgeSpeechSynthesisAdapter(default_voice_id="edge-default")
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    stream = await adapter.synthesize(synthesis_request)
    assert await anext(stream.chunks) == b"first"

    await stream.chunks.aclose()

    assert events.closed is True


@pytest.mark.asyncio
async def test_edge_adapter_surfaces_failure_before_starting_http_stream(monkeypatch):
    class _FailingCommunicate:
        def __init__(self, text: str, voice: str) -> None:
            pass

        async def stream(self):
            if False:
                yield {}
            raise RuntimeError("private edge failure")

    monkeypatch.setattr(
        "app.services.voice.speech_synthesis.providers.edge.edge_tts.Communicate",
        _FailingCommunicate,
    )
    adapter = EdgeSpeechSynthesisAdapter(default_voice_id="edge-default")
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(ProviderUnavailableError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert "private edge failure" not in str(exc_info.value)


@pytest.mark.asyncio
async def test_disabled_adapter_returns_stable_feature_error():
    adapter = DisabledSpeechSynthesisAdapter()
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(SynthesisDisabledError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "synthesis_disabled"


@pytest.mark.asyncio
async def test_deepgram_adapter_streams_the_configured_request():
    observed: dict[str, object] = {}
    client_creations = 0
    created_clients: list[httpx.AsyncClient] = []

    def handler(request: httpx.Request) -> httpx.Response:
        observed.update(
            method=request.method,
            path=request.url.path,
            query=dict(request.url.params),
            authorization=request.headers.get("Authorization"),
            payload=json.loads(request.content),
        )
        return httpx.Response(
            200,
            headers={"Content-Type": "audio/mpeg"},
            stream=_TwoChunkStream(),
        )

    def create_client() -> httpx.AsyncClient:
        nonlocal client_creations
        client_creations += 1
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        created_clients.append(client)
        return client

    adapter = DeepgramSpeechSynthesisAdapter(
        api_key="secret",
        default_voice_id="aura-default-en",
        timeout_seconds=30,
        client_factory=create_client,
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(mode="preset", voice_id="aura-test-en"),
        controls=SynthesisControls(),
        output_format="auto",
    )

    stream = await adapter.synthesize(synthesis_request)

    assert observed == {
        "method": "POST",
        "path": "/v1/speak",
        "query": {"model": "aura-test-en", "encoding": "mp3"},
        "authorization": "Token secret",
        "payload": {"text": "hello"},
    }
    assert [chunk async for chunk in stream.chunks] == [b"deepgram-", b"audio"]
    assert client_creations == 1
    assert created_clients[0].is_closed is False

    await adapter.aclose()

    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
async def test_deepgram_adapter_closes_upstream_response_when_consumer_cancels():
    upstream = _CloseTrackingStream()

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"Content-Type": "audio/mpeg"},
            stream=upstream,
        )

    adapter = DeepgramSpeechSynthesisAdapter(
        api_key="secret",
        default_voice_id="aura-default-en",
        timeout_seconds=30,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    stream = await adapter.synthesize(
        SynthesisRequest(
            text="hello",
            language=None,
            voice=VoiceSelection(),
            controls=SynthesisControls(),
        )
    )

    assert await anext(stream.chunks) == b"first"
    await stream.chunks.aclose()

    assert upstream.closed is True
    await adapter.aclose()


@pytest.mark.asyncio
async def test_deepgram_adapter_requires_an_api_key_before_network_access():
    def unexpected_client() -> httpx.AsyncClient:
        raise AssertionError("network client should not be created")

    adapter = DeepgramSpeechSynthesisAdapter(
        api_key="",
        default_voice_id="aura-default-en",
        timeout_seconds=30,
        client_factory=unexpected_client,
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(ProviderNotConfiguredError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "provider_not_configured"


@pytest.mark.asyncio
async def test_deepgram_adapter_normalizes_upstream_unavailability():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="provider internal details")

    adapter = DeepgramSpeechSynthesisAdapter(
        api_key="secret",
        default_voice_id="aura-default-en",
        timeout_seconds=30,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(ProviderUnavailableError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "provider_unavailable"
    assert "internal details" not in str(exc_info.value)


@pytest.mark.asyncio
async def test_deepgram_adapter_normalizes_upstream_timeout():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow provider", request=request)

    adapter = DeepgramSpeechSynthesisAdapter(
        api_key="secret",
        default_voice_id="aura-default-en",
        timeout_seconds=30,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(ProviderTimeoutError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "provider_timeout"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status_code", "error_type", "expected_code"),
    [
        (401, ProviderNotConfiguredError, "provider_not_configured"),
        (400, SpeechSynthesisError, "synthesis_failed"),
    ],
)
async def test_deepgram_adapter_normalizes_non_success_responses(
    status_code, error_type, expected_code
):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, text="private provider response")

    adapter = DeepgramSpeechSynthesisAdapter(
        api_key="secret",
        default_voice_id="aura-default-en",
        timeout_seconds=30,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(error_type) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == expected_code
    assert "private provider response" not in str(exc_info.value)


@pytest.mark.asyncio
async def test_deepgram_adapter_normalizes_network_unavailability():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("private network details", request=request)

    adapter = DeepgramSpeechSynthesisAdapter(
        api_key="secret",
        default_voice_id="aura-default-en",
        timeout_seconds=30,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
    )

    with pytest.raises(ProviderUnavailableError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "provider_unavailable"
    assert "private network details" not in str(exc_info.value)
