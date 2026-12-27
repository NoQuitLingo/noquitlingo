from pathlib import Path
import sys

import httpx
import pytest

from app.services.voice.speech_synthesis.base import (
    SynthesisControls,
    SynthesisRequest,
    VoiceSelection,
)
from app.services.voice.speech_synthesis.providers.remote_worker import (
    RemoteWorkerSpeechSynthesisAdapter,
)

SERVICE_ROOT = (
    Path(__file__).resolve().parents[2] / "apps" / "services" / "speech-synthesis"
)
sys.path.insert(0, str(SERVICE_ROOT))

from fake_worker.app import FakeWorkerConfig, create_app  # noqa: E402
from tests.helpers.speech_synthesis_worker_conformance import (  # noqa: E402
    SpeechSynthesisWorkerConformanceTarget,
    assert_speech_synthesis_worker_conformance,
)

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_fake_worker_passes_shared_protocol_conformance_suite():
    api_key = "conformance-key"
    app = create_app(
        FakeWorkerConfig(
            engine_id="fake-conformance",
            api_key=api_key,
            chunk_delay_seconds=0.02,
        )
    )
    saturated_app = create_app(
        FakeWorkerConfig(
            engine_id="fake-conformance",
            api_key=api_key,
            max_concurrent_requests=0,
        )
    )
    capability_limited_app = create_app(
        FakeWorkerConfig(
            engine_id="fake-conformance",
            api_key=api_key,
            accepted_languages=("en",),
        )
    )
    version_mismatch_app = create_app(
        FakeWorkerConfig(
            protocol_version=2,
            engine_id="fake-conformance",
            api_key=api_key,
        )
    )

    def timeout_client_factory() -> httpx.AsyncClient:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("conformance timeout", request=request)

        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    def version_mismatch_client_factory() -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=version_mismatch_app),
            base_url="http://worker",
        )

    async with (
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://worker"
        ) as client,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=saturated_app),
            base_url="http://worker",
        ) as saturated_client,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=capability_limited_app),
            base_url="http://worker",
        ) as capability_limited_client,
    ):
        readiness = await assert_speech_synthesis_worker_conformance(
            SpeechSynthesisWorkerConformanceTarget(
                app=app,
                client=client,
                capability_limited_client=capability_limited_client,
                saturated_client=saturated_client,
                expected_engine_id="fake-conformance",
                api_key=api_key,
                timeout_client_factory=timeout_client_factory,
                version_mismatch_client_factory=version_mismatch_client_factory,
            )
        )

    assert readiness.model_revision == "dev"


@pytest.mark.asyncio
async def test_fake_worker_readyz_exposes_compatibility_metadata():
    app = create_app(
        FakeWorkerConfig(
            engine_id="fake_engine",
            engine_version="engine-revision",
            model_id="fake-model",
            model_revision="model-revision",
        )
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.get("/readyz")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ready",
        "protocol_version": 1,
        "engine_id": "fake_engine",
        "engine_version": "engine-revision",
        "model_id": "fake-model",
        "model_revision": "model-revision",
        "capabilities": {
            "voice_modes": ["default", "preset", "reference", "design"],
            "controls": ["instruction", "speaking_rate", "target_duration_ms"],
            "output_formats": ["wav"],
            "streams_audio": True,
        },
    }


@pytest.mark.asyncio
async def test_fake_worker_synthesizes_a_streamable_wav_response():
    app = create_app(FakeWorkerConfig())

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.post(
            "/v1/synthesize",
            files={
                "request": (
                    None,
                    (
                        '{"text":"hello","voice":{"mode":"default"},'
                        '"controls":{},"output_format":"wav"}'
                    ),
                    "application/json",
                )
            },
        )

    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.headers["x-noquitlingo-audio-sample-rate-hz"] == "16000"
    assert response.headers["x-noquitlingo-audio-channels"] == "1"
    assert response.content.startswith(b"RIFF")
    assert b"WAVE" in response.content[:16]


@pytest.mark.asyncio
async def test_fake_worker_rejects_missing_bearer_token_when_configured():
    app = create_app(FakeWorkerConfig(api_key="worker-secret"))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        missing = await client.post(
            "/v1/synthesize",
            files={
                "request": (
                    None,
                    '{"text":"hello","voice":{"mode":"default"},'
                    '"controls":{},"output_format":"wav"}',
                    "application/json",
                )
            },
        )
        accepted = await client.post(
            "/v1/synthesize",
            headers={"Authorization": "Bearer worker-secret"},
            files={
                "request": (
                    None,
                    '{"text":"hello","voice":{"mode":"default"},'
                    '"controls":{},"output_format":"wav"}',
                    "application/json",
                )
            },
        )

    assert missing.status_code == 401
    assert accepted.status_code == 200


@pytest.mark.asyncio
async def test_fake_worker_rejects_work_above_bounded_capacity():
    app = create_app(FakeWorkerConfig(max_concurrent_requests=0))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.post(
            "/v1/synthesize",
            files={
                "request": (
                    None,
                    '{"text":"hello","voice":{"mode":"default"},'
                    '"controls":{},"output_format":"wav"}',
                    "application/json",
                )
            },
        )

    assert response.status_code == 429
    assert response.headers["retry-after"] == "1"
    assert response.json() == {
        "error": {
            "code": "capacity_exhausted",
            "message": "Worker capacity is exhausted",
        }
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("request_json", "reference", "expected_code"),
    [
        (
            '{"text":"hello","voice":{"mode":"reference"},'
            '"controls":{},"output_format":"wav"}',
            None,
            "invalid_request",
        ),
        (
            '{"text":"hello","voice":{"mode":"default"},'
            '"controls":{},"output_format":"wav"}',
            ("reference.wav", b"voice", "audio/wav"),
            "invalid_request",
        ),
        ("not-json", None, "invalid_request"),
        (
            '{"text":"' + ("a" * 2001) + '","voice":{"mode":"default"},'
            '"controls":{},"output_format":"wav"}',
            None,
            "invalid_request",
        ),
        (
            '{"text":"hello","voice":{"mode":"unknown"},'
            '"controls":{},"output_format":"wav"}',
            None,
            "invalid_request",
        ),
        (
            '{"text":"hello","voice":{"mode":"default","voice_id":"Ada"},'
            '"controls":{},"output_format":"wav"}',
            None,
            "invalid_request",
        ),
        (
            '{"text":"hello","voice":{"mode":"default"},'
            '"controls":{"speaking_rate":0},"output_format":"wav"}',
            None,
            "invalid_request",
        ),
    ],
)
async def test_fake_worker_uses_stable_error_envelope(
    request_json, reference, expected_code
):
    app = create_app(FakeWorkerConfig())
    files = {"request": (None, request_json, "application/json")}
    if reference is not None:
        files["reference_audio"] = reference

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.post("/v1/synthesize", files=files)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == expected_code


@pytest.mark.asyncio
async def test_remote_adapter_and_fake_worker_are_wire_compatible():
    app = create_app(FakeWorkerConfig(engine_id="fake_engine", api_key="worker-secret"))

    def client_factory() -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://worker"
        )

    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="http://worker",
        api_key="worker-secret",
        expected_engine_id="fake_engine",
        timeout_seconds=120,
        client_factory=client_factory,
    )
    synthesis_request = SynthesisRequest(
        text="hello",
        language="en-US",
        voice=VoiceSelection(),
        controls=SynthesisControls(),
        output_format="wav",
    )

    stream = await adapter.synthesize(synthesis_request)
    audio = b"".join([chunk async for chunk in stream.chunks])

    assert stream.info.provider_id == "worker"
    assert stream.info.engine_id == "fake_engine"
    assert stream.info.model_id == "fake-model"
    assert audio.startswith(b"RIFF")


@pytest.mark.asyncio
async def test_fake_worker_normalizes_missing_multipart_request_part():
    app = create_app(FakeWorkerConfig())

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as client:
        response = await client.post("/v1/synthesize")

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "invalid_request",
            "message": "Invalid synthesis request",
        }
    }
