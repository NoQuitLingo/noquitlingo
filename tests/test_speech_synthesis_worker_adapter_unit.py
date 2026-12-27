from email import policy
from email.parser import BytesParser
import json

import httpx
import pytest

from app.services.voice.speech_synthesis.base import (
    ReferenceAudio,
    SynthesisControls,
    SynthesisRequest,
    VoiceSelection,
)
from app.services.voice.speech_synthesis.errors import (
    CapacityExhaustedError,
    InvalidSynthesisRequestError,
    ProviderNotConfiguredError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    ProtocolMismatchError,
    UnsupportedCapabilityError,
)
from app.services.voice.speech_synthesis.providers.remote_worker import (
    RemoteWorkerSpeechSynthesisAdapter,
)


class _WorkerAudioStream(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"worker-"
        yield b"audio"


class _CloseTrackingWorkerStream(httpx.AsyncByteStream):
    def __init__(self) -> None:
        self.closed = False

    async def __aiter__(self):
        yield b"first"
        yield b"second"

    async def aclose(self) -> None:
        self.closed = True


def _multipart_parts(request: httpx.Request) -> dict[str, object]:
    message = BytesParser(policy=policy.default).parsebytes(
        b"Content-Type: "
        + request.headers["Content-Type"].encode("ascii")
        + b"\r\nMIME-Version: 1.0\r\n\r\n"
        + request.content
    )
    return {
        part.get_param("name", header="content-disposition"): part
        for part in message.iter_parts()
    }


@pytest.mark.asyncio
async def test_worker_adapter_maps_and_caches_ready_capabilities():
    ready_calls = 0
    client_creations = 0
    created_clients: list[httpx.AsyncClient] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal ready_calls
        assert request.headers["Authorization"] == "Bearer worker-key"
        if request.method == "POST":
            assert request.url.path == "/v1/synthesize"
            return httpx.Response(
                200,
                headers={"Content-Type": "audio/wav"},
                stream=_WorkerAudioStream(),
            )
        assert request.method == "GET"
        assert request.url.path == "/readyz"
        ready_calls += 1
        return httpx.Response(
            200,
            json={
                "status": "ready",
                "protocol_version": 1,
                "engine_id": "cosyvoice3",
                "engine_version": "engine-revision",
                "model_id": "Fun-CosyVoice3-0.5B-2512",
                "model_revision": "model-revision",
                "capabilities": {
                    "voice_modes": ["default", "preset", "reference"],
                    "controls": ["instruction", "speaking_rate"],
                    "output_formats": ["wav", "pcm_s16le"],
                    "streams_audio": True,
                },
            },
        )

    def create_client() -> httpx.AsyncClient:
        nonlocal client_creations
        client_creations += 1
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        created_clients.append(client)
        return client

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        readiness_ttl_seconds=5,
        client_factory=create_client,
    )

    first = await adapter.capabilities()
    second = await adapter.capabilities()
    stream = await adapter.synthesize(
        SynthesisRequest(
            text="hello",
            language=None,
            voice=VoiceSelection(),
            controls=SynthesisControls(),
        )
    )
    assert [chunk async for chunk in stream.chunks] == [b"worker-", b"audio"]

    assert first == second
    assert first.voice_modes == frozenset({"default", "preset", "reference"})
    assert first.controls == frozenset({"instruction", "speaking_rate"})
    assert first.output_formats == frozenset({"wav", "pcm_s16le"})
    assert first.streams_audio is True
    assert ready_calls == 1
    assert client_creations == 1
    assert created_clients[0].is_closed is False

    await adapter.aclose()

    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("protocol_version", "engine_id"),
    [(2, "cosyvoice3"), (1, "qwen3_tts")],
)
async def test_worker_adapter_rejects_protocol_or_engine_mismatch(
    protocol_version, engine_id
):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "status": "ready",
                "protocol_version": protocol_version,
                "engine_id": engine_id,
                "engine_version": "engine-revision",
                "model_id": "model-id",
                "model_revision": "model-revision",
                "capabilities": {
                    "voice_modes": ["default"],
                    "controls": [],
                    "output_formats": ["wav"],
                    "streams_audio": True,
                },
            },
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    with pytest.raises(ProtocolMismatchError) as exc_info:
        await adapter.capabilities()

    assert exc_info.value.code == "protocol_mismatch"


@pytest.mark.asyncio
async def test_worker_adapter_sends_multipart_and_streams_audio_response():
    observed: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "cosyvoice3",
                    "engine_version": "engine-revision",
                    "model_id": "model-id",
                    "model_revision": "model-revision",
                    "capabilities": {
                        "voice_modes": ["default", "reference"],
                        "controls": ["instruction"],
                        "output_formats": ["wav"],
                        "streams_audio": True,
                    },
                },
            )

        assert request.method == "POST"
        assert request.url.path == "/v1/synthesize"
        assert request.headers["Authorization"] == "Bearer worker-key"
        parts = _multipart_parts(request)
        request_part = parts["request"]
        reference_part = parts["reference_audio"]
        observed["request"] = json.loads(request_part.get_payload(decode=True))
        observed["reference"] = reference_part.get_payload(decode=True)
        observed["reference_media_type"] = reference_part.get_content_type()
        return httpx.Response(
            200,
            headers={
                "Content-Type": "audio/wav",
                "X-NoQuitLingo-Audio-Sample-Rate-Hz": "24000",
                "X-NoQuitLingo-Audio-Channels": "1",
            },
            stream=_WorkerAudioStream(),
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="你好",
        language="zh-CN",
        voice=VoiceSelection(mode="reference"),
        controls=SynthesisControls(instruction="Speak warmly"),
        output_format="wav",
    )

    stream = await adapter.synthesize(
        synthesis_request,
        reference_audio=ReferenceAudio(data=b"reference-bytes", media_type="audio/wav"),
    )

    assert observed == {
        "request": {
            "text": "你好",
            "language": "zh-CN",
            "voice": {"mode": "reference"},
            "controls": {"instruction": "Speak warmly"},
            "output_format": "wav",
        },
        "reference": b"reference-bytes",
        "reference_media_type": "audio/wav",
    }
    assert stream.info.engine_id == "cosyvoice3"
    assert stream.info.model_id == "model-id"
    assert stream.info.sample_rate_hz == 24000
    assert stream.info.channels == 1
    assert [chunk async for chunk in stream.chunks] == [b"worker-", b"audio"]


@pytest.mark.asyncio
async def test_worker_adapter_maps_capacity_exhaustion_before_streaming():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "cosyvoice3",
                    "engine_version": "engine-revision",
                    "model_id": "model-id",
                    "model_revision": "model-revision",
                    "capabilities": {
                        "voice_modes": ["default"],
                        "controls": [],
                        "output_formats": ["wav"],
                        "streams_audio": True,
                    },
                },
            )
        return httpx.Response(
            429,
            headers={"Retry-After": "7"},
            json={
                "error": {
                    "code": "capacity_exhausted",
                    "message": "Worker queue is full",
                }
            },
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="wav",
    )

    with pytest.raises(CapacityExhaustedError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "capacity_exhausted"
    assert exc_info.value.retry_after_seconds == 7


@pytest.mark.asyncio
async def test_worker_adapter_normalizes_synthesis_timeout():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "cosyvoice3",
                    "engine_version": "engine-revision",
                    "model_id": "model-id",
                    "model_revision": "model-revision",
                    "capabilities": {
                        "voice_modes": ["default"],
                        "controls": [],
                        "output_formats": ["wav"],
                        "streams_audio": True,
                    },
                },
            )
        raise httpx.ReadTimeout("slow worker", request=request)

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="wav",
    )

    with pytest.raises(ProviderTimeoutError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "provider_timeout"


@pytest.mark.asyncio
async def test_worker_adapter_normalizes_worker_unavailability():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "cosyvoice3",
                    "engine_version": "engine-revision",
                    "model_id": "model-id",
                    "model_revision": "model-revision",
                    "capabilities": {
                        "voice_modes": ["default"],
                        "controls": [],
                        "output_formats": ["wav"],
                        "streams_audio": True,
                    },
                },
            )
        return httpx.Response(503, text="private worker traceback")

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="wav",
    )

    with pytest.raises(ProviderUnavailableError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == "provider_unavailable"
    assert "traceback" not in str(exc_info.value)


@pytest.mark.asyncio
async def test_worker_adapter_treats_unready_worker_as_feature_unavailable():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            503,
            json={
                "status": "starting",
                "protocol_version": 1,
                "engine_id": "cosyvoice3",
                "engine_version": "engine-revision",
                "model_id": "model-id",
                "model_revision": "model-revision",
                "capabilities": {
                    "voice_modes": ["default"],
                    "controls": [],
                    "output_formats": ["wav"],
                    "streams_audio": True,
                },
            },
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    with pytest.raises(ProviderUnavailableError) as exc_info:
        await adapter.capabilities()

    assert exc_info.value.code == "provider_unavailable"


@pytest.mark.asyncio
async def test_worker_adapter_rejects_starting_readiness_even_with_http_200():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "status": "starting",
                "protocol_version": 1,
                "engine_id": "cosyvoice3",
                "engine_version": "engine-revision",
                "model_id": "model-id",
                "model_revision": "model-revision",
                "capabilities": {
                    "voice_modes": ["default"],
                    "controls": [],
                    "output_formats": ["wav"],
                    "streams_audio": True,
                },
            },
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    with pytest.raises(ProviderUnavailableError):
        await adapter.capabilities()


@pytest.mark.asyncio
@pytest.mark.parametrize("status_code", [401, 403])
async def test_worker_adapter_maps_readiness_auth_failure_to_configuration_error(
    status_code,
):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code)

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="wrong-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    with pytest.raises(ProviderNotConfiguredError):
        await adapter.capabilities()


@pytest.mark.asyncio
async def test_worker_adapter_requires_auth_for_non_loopback_worker():
    def unexpected_client() -> httpx.AsyncClient:
        raise AssertionError("network client should not be created")

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=unexpected_client,
    )

    with pytest.raises(ProviderNotConfiguredError) as exc_info:
        await adapter.capabilities()

    assert exc_info.value.code == "provider_not_configured"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("worker_code", "error_type"),
    [
        ("invalid_request", InvalidSynthesisRequestError),
        ("unsupported_capability", UnsupportedCapabilityError),
    ],
)
async def test_worker_adapter_maps_stable_worker_error_codes(worker_code, error_type):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "cosyvoice3",
                    "engine_version": "engine-revision",
                    "model_id": "model-id",
                    "model_revision": "model-revision",
                    "capabilities": {
                        "voice_modes": ["default"],
                        "controls": [],
                        "output_formats": ["wav"],
                        "streams_audio": True,
                    },
                },
            )
        return httpx.Response(
            422,
            json={
                "error": {
                    "code": worker_code,
                    "message": "Worker rejected request",
                }
            },
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="wav",
    )

    with pytest.raises(error_type) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert exc_info.value.code == worker_code


@pytest.mark.asyncio
async def test_worker_adapter_normalizes_readiness_timeout():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow readiness", request=request)

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    with pytest.raises(ProviderTimeoutError):
        await adapter.capabilities()


@pytest.mark.asyncio
async def test_worker_adapter_treats_invalid_readiness_as_protocol_mismatch():
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"status": "ready"})

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    with pytest.raises(ProtocolMismatchError):
        await adapter.capabilities()


@pytest.mark.asyncio
async def test_worker_adapter_closes_upstream_response_when_consumer_cancels():
    upstream = _CloseTrackingWorkerStream()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "cosyvoice3",
                    "engine_version": "engine-revision",
                    "model_id": "model-id",
                    "model_revision": "model-revision",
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
            headers={"Content-Type": "audio/wav"},
            stream=upstream,
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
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
            output_format="wav",
        )
    )

    assert await anext(stream.chunks) == b"first"
    await stream.chunks.aclose()

    assert upstream.closed is True
    await adapter.aclose()


@pytest.mark.asyncio
async def test_worker_adapter_normalizes_synthesis_network_failure():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/readyz":
            return httpx.Response(
                200,
                json={
                    "status": "ready",
                    "protocol_version": 1,
                    "engine_id": "cosyvoice3",
                    "engine_version": "engine-revision",
                    "model_id": "model-id",
                    "model_revision": "model-revision",
                    "capabilities": {
                        "voice_modes": ["default"],
                        "controls": [],
                        "output_formats": ["wav"],
                        "streams_audio": True,
                    },
                },
            )
        raise httpx.ConnectError("private network details", request=request)

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key="worker-key",
        expected_engine_id="cosyvoice3",
        timeout_seconds=120,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language=None,
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="wav",
    )

    with pytest.raises(ProviderUnavailableError) as exc_info:
        await adapter.synthesize(synthesis_request)

    assert "private network details" not in str(exc_info.value)
