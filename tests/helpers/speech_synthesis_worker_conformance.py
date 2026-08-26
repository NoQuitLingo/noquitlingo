"""Reusable V1 conformance suite for every isolated synthesis worker."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
import json

import httpx
import pytest
from starlette.types import ASGIApp

from app.services.voice.speech_synthesis.errors import (
    ProtocolMismatchError,
    ProviderTimeoutError,
)
from app.services.voice.speech_synthesis.providers.remote_worker import (
    RemoteWorkerSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.worker_protocol import (
    WORKER_PROTOCOL_VERSION,
    WorkerReadiness,
)

ClientFactory = Callable[[], httpx.AsyncClient]


@dataclass(frozen=True)
class SpeechSynthesisWorkerConformanceTarget:
    """All variants a worker must expose from its isolated test fixture."""

    app: ASGIApp
    client: httpx.AsyncClient
    capability_limited_client: httpx.AsyncClient
    saturated_client: httpx.AsyncClient
    expected_engine_id: str
    api_key: str
    timeout_client_factory: ClientFactory
    version_mismatch_client_factory: ClientFactory
    supported_language: str = "en-US"
    unsupported_language: str = "zh-Hans"
    operation_timeout_seconds: float = 2.0

    @property
    def authorization_headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key}"}


def _request_json(
    *,
    text: str = "worker conformance",
    voice: dict[str, object] | None = None,
    controls: dict[str, object] | None = None,
    output_format: str = "wav",
    language: str | None = None,
) -> str:
    payload: dict[str, object] = {
        "text": text,
        "voice": voice or {"mode": "default"},
        "controls": controls or {},
        "output_format": output_format,
    }
    if language is not None:
        payload["language"] = language
    return json.dumps(payload)


def _request_files(request_json: str) -> dict[str, tuple[None, str, str]]:
    return {"request": (None, request_json, "application/json")}


async def assert_speech_synthesis_worker_conformance(
    target: SpeechSynthesisWorkerConformanceTarget,
) -> WorkerReadiness:
    """Run the complete protocol suite required of fake and model workers."""

    readiness = await _assert_readiness_and_version(target)
    await _assert_authentication(target)
    await _assert_capability_validation(target)
    await _assert_capacity_exhaustion(target)
    await _assert_incremental_stream_and_cancellation(target, readiness)
    await _assert_timeout_mapping(target)
    await _assert_version_mismatch_mapping(target)
    return readiness


async def _assert_readiness_and_version(
    target: SpeechSynthesisWorkerConformanceTarget,
) -> WorkerReadiness:
    response = await asyncio.wait_for(
        target.client.get("/readyz", headers=target.authorization_headers),
        timeout=target.operation_timeout_seconds,
    )
    assert response.status_code == 200
    readiness = WorkerReadiness.model_validate(response.json())
    assert readiness.status == "ready"
    assert readiness.protocol_version == WORKER_PROTOCOL_VERSION
    assert readiness.engine_id == target.expected_engine_id
    assert readiness.capabilities.output_formats
    return readiness


async def _assert_authentication(
    target: SpeechSynthesisWorkerConformanceTarget,
) -> None:
    readiness = await asyncio.wait_for(
        target.client.get("/readyz"), timeout=target.operation_timeout_seconds
    )
    synthesis = await asyncio.wait_for(
        target.client.post("/v1/synthesize", files=_request_files(_request_json())),
        timeout=target.operation_timeout_seconds,
    )
    for response in (readiness, synthesis):
        assert response.status_code == 401
        assert response.json()["error"]["code"] == "unauthorized"


async def _assert_capability_validation(
    target: SpeechSynthesisWorkerConformanceTarget,
) -> None:
    readiness_response = await asyncio.wait_for(
        target.capability_limited_client.get(
            "/readyz", headers=target.authorization_headers
        ),
        timeout=target.operation_timeout_seconds,
    )
    assert readiness_response.status_code == 200
    readiness = WorkerReadiness.model_validate(readiness_response.json())
    advertised = set(readiness.capabilities.output_formats)
    unsupported_format = next(
        (
            candidate
            for candidate in ("wav", "mp3", "pcm_s16le")
            if candidate not in advertised
        ),
        None,
    )
    assert unsupported_format is not None, (
        "The shared conformance suite needs at least one undeclared output "
        "format to verify capability rejection"
    )
    format_response = await asyncio.wait_for(
        target.capability_limited_client.post(
            "/v1/synthesize",
            headers=target.authorization_headers,
            files=_request_files(_request_json(output_format=unsupported_format)),
        ),
        timeout=target.operation_timeout_seconds,
    )
    assert format_response.status_code == 422
    assert format_response.json()["error"]["code"] == "unsupported_capability"

    accepted_languages = readiness.capabilities.accepted_languages
    assert accepted_languages is not None, (
        "The capability-limited conformance variant must advertise a language "
        "allowlist so worker-side language rejection is exercised"
    )
    assert _language_is_accepted(
        target.supported_language, tuple(accepted_languages)
    ), "The conformance target's supported_language must match its allowlist"
    assert not _language_is_accepted(
        target.unsupported_language, tuple(accepted_languages)
    ), "The conformance target's unsupported_language must be outside its allowlist"
    supported_language_response = await asyncio.wait_for(
        target.capability_limited_client.post(
            "/v1/synthesize",
            headers=target.authorization_headers,
            files=_request_files(_request_json(language=target.supported_language)),
        ),
        timeout=target.operation_timeout_seconds,
    )
    assert supported_language_response.status_code == 200
    language_response = await asyncio.wait_for(
        target.capability_limited_client.post(
            "/v1/synthesize",
            headers=target.authorization_headers,
            files=_request_files(_request_json(language=target.unsupported_language)),
        ),
        timeout=target.operation_timeout_seconds,
    )
    assert language_response.status_code == 422
    assert language_response.json()["error"]["code"] == "unsupported_capability"


def _language_is_accepted(requested: str, accepted_languages: tuple[str, ...]) -> bool:
    normalized_request = requested.strip().casefold()
    return any(
        normalized_request == normalized_range
        or normalized_request.startswith(f"{normalized_range}-")
        for accepted in accepted_languages
        if (normalized_range := accepted.strip().casefold())
    )


async def _assert_capacity_exhaustion(
    target: SpeechSynthesisWorkerConformanceTarget,
) -> None:
    response = await asyncio.wait_for(
        target.saturated_client.post(
            "/v1/synthesize",
            headers=target.authorization_headers,
            files=_request_files(_request_json()),
        ),
        timeout=target.operation_timeout_seconds,
    )
    assert response.status_code == 429
    assert response.headers.get("retry-after")
    assert response.json()["error"]["code"] == "capacity_exhausted"


async def _assert_incremental_stream_and_cancellation(
    target: SpeechSynthesisWorkerConformanceTarget,
    readiness: WorkerReadiness,
) -> None:
    if not readiness.capabilities.streams_audio:
        response = await asyncio.wait_for(
            target.client.post(
                "/v1/synthesize",
                headers=target.authorization_headers,
                files=_request_files(
                    _request_json(
                        text="non-streaming conformance",
                        output_format=readiness.capabilities.output_formats[0],
                    )
                ),
            ),
            timeout=target.operation_timeout_seconds,
        )
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("audio/")
        assert response.content
        return

    output_format = (
        "pcm_s16le"
        if "pcm_s16le" in readiness.capabilities.output_formats
        else readiness.capabilities.output_formats[0]
    )
    request = httpx.Request(
        "POST",
        "http://worker/v1/synthesize",
        headers=target.authorization_headers,
        files=_request_files(
            _request_json(text="a" * 1000, output_format=output_format)
        ),
    )
    request_body = await request.aread()
    response_messages: asyncio.Queue[dict[str, object]] = asyncio.Queue()
    disconnected = asyncio.Event()
    request_sent = False

    async def receive() -> dict[str, object]:
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {
                "type": "http.request",
                "body": request_body,
                "more_body": False,
            }
        await disconnected.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        await response_messages.put(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/v1/synthesize",
        "raw_path": b"/v1/synthesize",
        "query_string": b"",
        "headers": [(name.lower(), value) for name, value in request.headers.raw],
        "client": ("127.0.0.1", 1234),
        "server": ("worker", 80),
        "root_path": "",
    }
    app_task = asyncio.create_task(target.app(scope, receive, send))
    try:
        start = await asyncio.wait_for(
            response_messages.get(), timeout=target.operation_timeout_seconds
        )
        first_chunk = await asyncio.wait_for(
            response_messages.get(), timeout=target.operation_timeout_seconds
        )
        assert start["type"] == "http.response.start"
        assert start["status"] == 200
        assert first_chunk["type"] == "http.response.body"
        assert first_chunk["body"]
        assert first_chunk["more_body"] is True
        assert app_task.done() is False, (
            "Worker buffered the complete response before its first audio chunk"
        )
    finally:
        disconnected.set()
        await asyncio.wait_for(app_task, timeout=target.operation_timeout_seconds)

    recovered = await asyncio.wait_for(
        target.client.post(
            "/v1/synthesize",
            headers=target.authorization_headers,
            files=_request_files(
                _request_json(text="recovered", output_format=output_format)
            ),
        ),
        timeout=target.operation_timeout_seconds,
    )
    assert recovered.status_code == 200
    assert recovered.headers["content-type"].startswith("audio/")
    assert recovered.content


async def _assert_timeout_mapping(
    target: SpeechSynthesisWorkerConformanceTarget,
) -> None:
    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key=target.api_key,
        expected_engine_id=target.expected_engine_id,
        timeout_seconds=target.operation_timeout_seconds,
        client_factory=target.timeout_client_factory,
    )
    try:
        with pytest.raises(ProviderTimeoutError):
            await adapter.capabilities()
    finally:
        await adapter.aclose()


async def _assert_version_mismatch_mapping(
    target: SpeechSynthesisWorkerConformanceTarget,
) -> None:
    adapter = RemoteWorkerSpeechSynthesisAdapter(
        base_url="https://worker.test",
        api_key=target.api_key,
        expected_engine_id=target.expected_engine_id,
        timeout_seconds=target.operation_timeout_seconds,
        client_factory=target.version_mismatch_client_factory,
    )
    try:
        with pytest.raises(ProtocolMismatchError):
            await adapter.capabilities()
    finally:
        await adapter.aclose()
