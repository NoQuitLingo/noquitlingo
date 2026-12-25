"""A deterministic, dependency-light synthesis worker for protocol testing."""

import asyncio
from dataclasses import dataclass
from io import BytesIO
import math
import os
import struct
from typing import Literal
import wave

from fastapi import (
    FastAPI,
    File,
    Form,
    Header,
    UploadFile,
)
from fastapi.exceptions import RequestValidationError
from fastapi.requests import Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.background import BackgroundTask


@dataclass(frozen=True)
class FakeWorkerConfig:
    protocol_version: int = 1
    engine_id: str = "fake"
    engine_version: str = "dev"
    model_id: str = "fake-model"
    model_revision: str = "dev"
    api_key: str = ""
    max_concurrent_requests: int = 1
    max_text_chars: int = 2000
    chunk_delay_seconds: float = 0.0
    accepted_languages: tuple[str, ...] | None = None

    @classmethod
    def from_env(cls) -> "FakeWorkerConfig":
        return cls(
            engine_id=os.getenv("SPEECH_SYNTHESIS_FAKE_ENGINE_ID", "fake"),
            engine_version=os.getenv("SPEECH_SYNTHESIS_FAKE_ENGINE_VERSION", "dev"),
            model_id=os.getenv("SPEECH_SYNTHESIS_FAKE_MODEL_ID", "fake-model"),
            model_revision=os.getenv("SPEECH_SYNTHESIS_FAKE_MODEL_REVISION", "dev"),
            api_key=os.getenv("SPEECH_SYNTHESIS_WORKER_API_KEY", ""),
            max_concurrent_requests=int(
                os.getenv("SPEECH_SYNTHESIS_MAX_CONCURRENT_REQUESTS", "1")
            ),
            max_text_chars=int(os.getenv("SPEECH_SYNTHESIS_MAX_TEXT_CHARS", "2000")),
            chunk_delay_seconds=float(
                os.getenv("SPEECH_SYNTHESIS_FAKE_CHUNK_DELAY_SECONDS", "0")
            ),
        )


class _Voice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["default", "preset", "reference", "design"]
    voice_id: str | None = None
    description: str | None = None


class _Controls(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instruction: str | None = None
    speaking_rate: float | None = Field(default=None, gt=0)
    target_duration_ms: int | None = Field(default=None, gt=0)


class _Request(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    language: str | None = None
    voice: _Voice
    controls: _Controls
    output_format: Literal["auto", "mp3", "wav", "pcm_s16le"]


def create_app(config: FakeWorkerConfig | None = None) -> FastAPI:
    active_config = config or FakeWorkerConfig()
    app = FastAPI(title="NoQuitLingo Speech Synthesis Fake Worker")
    active_requests = 0

    def try_reserve_capacity() -> bool:
        nonlocal active_requests
        if (
            active_config.max_concurrent_requests <= 0
            or active_requests >= active_config.max_concurrent_requests
        ):
            return False
        # No await occurs between the check and increment, so this is atomic
        # within the worker's event loop and cannot turn a 429 into a waiter.
        active_requests += 1
        return True

    @app.exception_handler(RequestValidationError)
    async def validation_error(
        _request: Request, _exc: RequestValidationError
    ) -> JSONResponse:
        return _error_response(422, "invalid_request", "Invalid synthesis request")

    @app.get("/readyz")
    async def readyz(authorization: str | None = Header(default=None)):
        if not _is_authorized(active_config, authorization):
            return _error_response(401, "unauthorized", "Unauthorized")
        capabilities: dict[str, object] = {
            "voice_modes": ["default", "preset", "reference", "design"],
            "controls": [
                "instruction",
                "speaking_rate",
                "target_duration_ms",
            ],
            "output_formats": ["wav"],
            "streams_audio": True,
        }
        if active_config.accepted_languages is not None:
            capabilities["accepted_languages"] = list(active_config.accepted_languages)
        return {
            "status": "ready",
            "protocol_version": active_config.protocol_version,
            "engine_id": active_config.engine_id,
            "engine_version": active_config.engine_version,
            "model_id": active_config.model_id,
            "model_revision": active_config.model_revision,
            "capabilities": capabilities,
        }

    @app.post("/v1/synthesize")
    async def synthesize(
        request: str = Form(...),
        reference_audio: UploadFile | None = File(default=None),
        authorization: str | None = Header(default=None),
    ):
        if not _is_authorized(active_config, authorization):
            return _error_response(401, "unauthorized", "Unauthorized")
        if not try_reserve_capacity():
            return _error_response(
                429,
                "capacity_exhausted",
                "Worker capacity is exhausted",
                retry_after_seconds=1,
            )
        released = False

        def release_capacity() -> None:
            nonlocal active_requests, released
            if released:
                return
            released = True
            active_requests -= 1

        def invalid(message: str) -> JSONResponse:
            release_capacity()
            return _error_response(422, "invalid_request", message)

        def unsupported(message: str) -> JSONResponse:
            release_capacity()
            return _error_response(422, "unsupported_capability", message)

        try:
            synthesis_request = _Request.model_validate_json(request)
        except ValidationError:
            return invalid("Invalid synthesis request")

        if not synthesis_request.text.strip():
            return invalid("Text is required")
        if len(synthesis_request.text) > active_config.max_text_chars:
            return invalid(
                f"Text exceeds the {active_config.max_text_chars} character limit"
            )
        if (
            synthesis_request.language is not None
            and active_config.accepted_languages is not None
            and not _language_is_accepted(
                synthesis_request.language, active_config.accepted_languages
            )
        ):
            return unsupported(
                f"Language {synthesis_request.language!r} is not supported"
            )
        voice = synthesis_request.voice
        if voice.mode != "preset" and voice.voice_id is not None:
            return invalid("voice_id is only valid in preset voice mode")
        if voice.mode == "preset" and not (voice.voice_id and voice.voice_id.strip()):
            return invalid("Preset voice mode requires a voice_id")
        if voice.mode != "design" and voice.description is not None:
            return invalid("description is only valid in design voice mode")
        if voice.mode == "design" and not (
            voice.description and voice.description.strip()
        ):
            return invalid("Design voice mode requires a description")
        if synthesis_request.voice.mode == "reference":
            if reference_audio is None or not await reference_audio.read():
                return invalid("Reference audio is required")
        elif reference_audio is not None:
            return invalid("Reference audio is only valid in reference mode")
        if synthesis_request.output_format not in {"auto", "wav"}:
            return unsupported("Fake worker only supports WAV")

        wav_bytes = _sine_wave_wav(synthesis_request.text)

        async def chunks():
            try:
                chunk_size = 1024
                for offset in range(0, len(wav_bytes), chunk_size):
                    yield wav_bytes[offset : offset + chunk_size]
                    if active_config.chunk_delay_seconds > 0:
                        await asyncio.sleep(active_config.chunk_delay_seconds)
            finally:
                release_capacity()

        return StreamingResponse(
            chunks(),
            media_type="audio/wav",
            headers={
                "X-NoQuitLingo-Audio-Sample-Rate-Hz": "16000",
                "X-NoQuitLingo-Audio-Channels": "1",
                "X-NoQuitLingo-Queue-Wait-Ms": "0",
            },
            background=BackgroundTask(release_capacity),
        )

    return app


def _is_authorized(config: FakeWorkerConfig, authorization: str | None) -> bool:
    return not config.api_key or authorization == f"Bearer {config.api_key}"


def _language_is_accepted(requested: str, accepted_languages: tuple[str, ...]) -> bool:
    normalized_request = requested.strip().casefold()
    return any(
        normalized_request == normalized_range
        or normalized_request.startswith(f"{normalized_range}-")
        for accepted in accepted_languages
        if (normalized_range := accepted.strip().casefold())
    )


def _error_response(
    status_code: int,
    code: str,
    message: str,
    *,
    retry_after_seconds: int | None = None,
) -> JSONResponse:
    headers = (
        {"Retry-After": str(retry_after_seconds)}
        if retry_after_seconds is not None
        else None
    )
    return JSONResponse(
        status_code=status_code,
        headers=headers,
        content={"error": {"code": code, "message": message}},
    )


def _sine_wave_wav(text: str) -> bytes:
    sample_rate = 16000
    duration_seconds = min(max(len(text) * 0.015, 0.1), 1.0)
    frame_count = int(sample_rate * duration_seconds)
    frequency_hz = 440
    amplitude = 4096
    output = BytesIO()
    with wave.open(output, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(
            b"".join(
                struct.pack(
                    "<h",
                    int(
                        amplitude
                        * math.sin(2 * math.pi * frequency_hz * index / sample_rate)
                    ),
                )
                for index in range(frame_count)
            )
        )
    return output.getvalue()


app = create_app(FakeWorkerConfig.from_env())
