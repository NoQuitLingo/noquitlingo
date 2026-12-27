"""FastAPI host for isolated speech-synthesis engines."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
import logging
import os
from pathlib import Path
import tempfile
from typing import Awaitable, Callable, Literal

from anyio import CancelScope, open_file, to_thread
from fastapi import FastAPI, File, Form, Header, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.requests import Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import ValidationError

from .engine import OutputFormat, SynthesisEngine, SynthesisInput
from .errors import WorkerRequestError, invalid_request, unsupported_capability
from .protocol import SynthesisRequest

LOGGER = logging.getLogger("noquitlingo.speech_synthesis.worker")
WORKER_PROTOCOL_VERSION = 1


@dataclass(frozen=True)
class WorkerSettings:
    api_key: str = ""
    max_concurrent_requests: int = 1
    max_text_chars: int = 2000
    max_reference_audio_bytes: int = 20 * 1024 * 1024
    load_engine_on_startup: bool = True

    @classmethod
    def from_env(cls) -> "WorkerSettings":
        return cls(
            api_key=os.getenv("SPEECH_SYNTHESIS_WORKER_API_KEY", ""),
            max_concurrent_requests=int(
                os.getenv("SPEECH_SYNTHESIS_MAX_CONCURRENT_REQUESTS", "1")
            ),
            max_text_chars=int(os.getenv("SPEECH_SYNTHESIS_MAX_TEXT_CHARS", "2000")),
            max_reference_audio_bytes=int(
                os.getenv(
                    "SPEECH_SYNTHESIS_MAX_REFERENCE_AUDIO_BYTES",
                    str(20 * 1024 * 1024),
                )
            ),
        )


class WorkerRuntime:
    def __init__(self, engine: SynthesisEngine, settings: WorkerSettings) -> None:
        self.engine = engine
        self.settings = settings
        self.status: Literal["ready", "starting", "unavailable"] = (
            "starting" if settings.load_engine_on_startup else "ready"
        )
        self.active_requests = 0
        self._load_task: asyncio.Task[None] | None = None

    def start_loading(self) -> None:
        self._load_task = asyncio.create_task(self._load())

    async def _load(self) -> None:
        try:
            await self.engine.start()
        except asyncio.CancelledError:
            raise
        except BaseException:
            self.status = "unavailable"
            LOGGER.exception(
                "Speech synthesis engine failed to load",
                extra={"engine_id": self.engine.metadata.engine_id},
            )
        else:
            self.status = "ready"

    async def close(self) -> None:
        if self._load_task is not None:
            if not self._load_task.done():
                self._load_task.cancel()
            try:
                await self._load_task
            except asyncio.CancelledError:
                pass
        await self.engine.close()

    def reserve(self) -> bool:
        if (
            self.settings.max_concurrent_requests <= 0
            or self.active_requests >= self.settings.max_concurrent_requests
        ):
            return False
        self.active_requests += 1
        return True

    def release(self) -> None:
        self.active_requests = max(0, self.active_requests - 1)


class ClosingStreamingResponse(StreamingResponse):
    """Close the provider iterator on receive- and send-side disconnects."""

    def __init__(
        self,
        *args,
        close_callback: Callable[[], Awaitable[None]],
        **kwargs,
    ) -> None:
        super().__init__(*args, **kwargs)
        self._close_callback = close_callback

    async def __call__(self, scope, receive, send) -> None:  # type: ignore[no-untyped-def]
        try:
            await super().__call__(scope, receive, send)
        finally:
            with CancelScope(shield=True):
                try:
                    close = getattr(self.body_iterator, "aclose", None)
                    if close is not None:
                        await close()
                finally:
                    await self._close_callback()


def create_worker_app(
    engine: SynthesisEngine, settings: WorkerSettings | None = None
) -> FastAPI:
    active_settings = settings or WorkerSettings.from_env()
    runtime = WorkerRuntime(engine, active_settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if active_settings.load_engine_on_startup:
            runtime.start_loading()
        try:
            yield
        finally:
            await runtime.close()

    app = FastAPI(
        title=f"NoQuitLingo Speech Synthesis Worker ({engine.metadata.engine_id})",
        lifespan=lifespan,
    )
    app.state.runtime = runtime

    @app.exception_handler(RequestValidationError)
    async def validation_error(
        _request: Request, _exc: RequestValidationError
    ) -> JSONResponse:
        return _error_response(422, "invalid_request", "Invalid synthesis request")

    @app.get("/readyz")
    async def readyz(authorization: str | None = Header(default=None)):
        if not _is_authorized(active_settings, authorization):
            return _error_response(401, "unauthorized", "Unauthorized")
        metadata = engine.metadata
        capabilities = metadata.capabilities
        content: dict[str, object] = {
            "status": runtime.status,
            "protocol_version": WORKER_PROTOCOL_VERSION,
            "engine_id": metadata.engine_id,
            "engine_version": metadata.engine_version,
            "model_id": metadata.model_id,
            "model_revision": metadata.model_revision,
            "capabilities": {
                "voice_modes": list(capabilities.voice_modes),
                "controls": list(capabilities.controls),
                "output_formats": list(capabilities.output_formats),
                "streams_audio": capabilities.streams_audio,
                **(
                    {"accepted_languages": list(capabilities.accepted_languages)}
                    if capabilities.accepted_languages is not None
                    else {}
                ),
            },
        }
        return JSONResponse(
            status_code=200 if runtime.status == "ready" else 503,
            content=content,
        )

    @app.post("/v1/synthesize")
    async def synthesize(
        request: str = Form(...),
        reference_audio: UploadFile | None = File(default=None),
        authorization: str | None = Header(default=None),
    ):
        if not _is_authorized(active_settings, authorization):
            return _error_response(401, "unauthorized", "Unauthorized")
        if runtime.status != "ready":
            return _error_response(503, "provider_unavailable", "Worker is not ready")
        if not runtime.reserve():
            return _error_response(
                429,
                "capacity_exhausted",
                "Worker capacity is exhausted",
                retry_after_seconds=1,
            )

        released = False
        reference_path: Path | None = None

        async def finalize() -> None:
            nonlocal reference_path, released
            if released:
                return
            released = True
            path_to_remove = reference_path
            reference_path = None
            try:
                if path_to_remove is not None:
                    with CancelScope(shield=True):
                        await _unlink_file(path_to_remove)
            finally:
                runtime.release()

        try:
            parsed = SynthesisRequest.model_validate_json(request)
            output_format = _validate_request(
                parsed,
                reference_audio=reference_audio,
                engine=engine,
                max_text_chars=active_settings.max_text_chars,
            )
            if reference_audio is not None:
                reference_path = await _save_reference_audio(
                    reference_audio,
                    max_bytes=active_settings.max_reference_audio_bytes,
                )
            engine_request = SynthesisInput(
                text=parsed.text,
                language=parsed.language,
                voice_mode=parsed.voice.mode,
                voice_id=parsed.voice.voice_id,
                voice_description=parsed.voice.description,
                instruction=parsed.controls.instruction,
                speaking_rate=parsed.controls.speaking_rate,
                target_duration_ms=parsed.controls.target_duration_ms,
                output_format=output_format,
                reference_audio_path=(
                    str(reference_path) if reference_path is not None else None
                ),
                reference_media_type=(
                    reference_audio.content_type
                    if reference_audio is not None
                    else None
                ),
            )
            audio = await engine.synthesize(engine_request)
        except ValidationError:
            await finalize()
            return _error_response(422, "invalid_request", "Invalid synthesis request")
        except WorkerRequestError as exc:
            await finalize()
            return _error_response(
                exc.status_code,
                exc.code,
                exc.message,
                retry_after_seconds=exc.retry_after_seconds,
            )
        except asyncio.CancelledError:
            await finalize()
            raise
        except BaseException:
            await finalize()
            LOGGER.exception(
                "Speech synthesis inference failed",
                extra={"engine_id": engine.metadata.engine_id},
            )
            return _error_response(
                503, "provider_unavailable", "Speech synthesis failed"
            )

        async def response_chunks():
            try:
                async for chunk in audio.chunks:
                    if chunk:
                        yield chunk
            finally:
                await close_audio()

        close_lock = asyncio.Lock()
        close_task: asyncio.Task[None] | None = None

        async def close_audio() -> None:
            nonlocal close_task
            async with close_lock:
                if close_task is None:
                    close_task = asyncio.create_task(close_audio_resources())
                active_close_task = close_task
            await asyncio.shield(active_close_task)

        async def close_audio_resources() -> None:
            try:
                close = getattr(audio.chunks, "aclose", None)
                if close is not None:
                    await close()
            finally:
                await finalize()

        return ClosingStreamingResponse(
            response_chunks(),
            media_type=audio.media_type,
            headers={
                "X-NoQuitLingo-Audio-Sample-Rate-Hz": str(audio.sample_rate_hz),
                "X-NoQuitLingo-Audio-Channels": str(audio.channels),
                "X-NoQuitLingo-Queue-Wait-Ms": "0",
            },
            close_callback=close_audio,
        )

    return app


def _validate_request(
    request: SynthesisRequest,
    *,
    reference_audio: UploadFile | None,
    engine: SynthesisEngine,
    max_text_chars: int,
) -> OutputFormat:
    capabilities = engine.metadata.capabilities
    if not request.text.strip():
        raise invalid_request("Text is required")
    if len(request.text) > max_text_chars:
        raise invalid_request(f"Text exceeds the {max_text_chars} character limit")
    if request.voice.mode not in capabilities.voice_modes:
        raise unsupported_capability(
            f"Voice mode {request.voice.mode!r} is not supported"
        )
    if request.voice.mode != "preset" and request.voice.voice_id is not None:
        raise invalid_request("voice_id is only valid in preset voice mode")
    if request.voice.mode == "preset" and not (
        request.voice.voice_id and request.voice.voice_id.strip()
    ):
        raise invalid_request("Preset voice mode requires a voice_id")
    if request.voice.mode != "design" and request.voice.description is not None:
        raise invalid_request("description is only valid in design voice mode")
    if request.voice.mode == "design" and not (
        request.voice.description and request.voice.description.strip()
    ):
        raise invalid_request("Design voice mode requires a description")
    if request.voice.mode == "reference" and reference_audio is None:
        raise invalid_request("Reference audio is required")
    if request.voice.mode != "reference" and reference_audio is not None:
        raise invalid_request("Reference audio is only valid in reference mode")
    if (
        request.language is not None
        and capabilities.accepted_languages is not None
        and not _language_is_accepted(request.language, capabilities.accepted_languages)
    ):
        raise unsupported_capability(f"Language {request.language!r} is not supported")

    controls = {
        "instruction": request.controls.instruction,
        "speaking_rate": request.controls.speaking_rate,
        "target_duration_ms": request.controls.target_duration_ms,
    }
    for name, value in controls.items():
        if value is not None and name not in capabilities.controls:
            raise unsupported_capability(f"Control {name!r} is not supported")

    if request.output_format == "auto":
        if capabilities.streams_audio and "pcm_s16le" in capabilities.output_formats:
            return "pcm_s16le"
        if "wav" in capabilities.output_formats:
            return "wav"
        return capabilities.output_formats[0]
    if request.output_format not in capabilities.output_formats:
        raise unsupported_capability(
            f"Output format {request.output_format!r} is not supported"
        )
    return request.output_format


async def _save_reference_audio(upload: UploadFile, *, max_bytes: int) -> Path:
    suffix = Path(upload.filename or "reference").suffix[:10]
    with CancelScope(shield=True):
        path = await to_thread.run_sync(_create_reference_audio_file, suffix)
    total = 0
    output = None
    try:
        with CancelScope(shield=True):
            output = await open_file(path, "wb")
        while chunk := await upload.read(64 * 1024):
            total += len(chunk)
            if total > max_bytes:
                raise invalid_request(
                    f"Reference audio exceeds the {max_bytes} byte limit"
                )
            await output.write(chunk)
        with CancelScope(shield=True):
            await output.aclose()
    except BaseException:
        with CancelScope(shield=True):
            try:
                try:
                    if output is not None:
                        await output.aclose()
                except BaseException:
                    LOGGER.warning(
                        "Failed to close request-scoped reference audio during cleanup",
                        exc_info=True,
                    )
            finally:
                await _unlink_file(path)
        raise
    if total == 0:
        with CancelScope(shield=True):
            await _unlink_file(path)
        raise invalid_request("Reference audio is required")
    return path


def _create_reference_audio_file(suffix: str) -> Path:
    file_descriptor, raw_path = tempfile.mkstemp(
        prefix="noquitlingo-tts-", suffix=suffix
    )
    try:
        return Path(raw_path)
    finally:
        os.close(file_descriptor)


async def _unlink_file(path: Path) -> None:
    await to_thread.run_sync(_unlink_file_sync, path)


def _unlink_file_sync(path: Path) -> None:
    path.unlink(missing_ok=True)


def _language_is_accepted(requested: str, accepted_languages: tuple[str, ...]) -> bool:
    """Match a BCP-47 request tag against worker language ranges."""

    normalized_request = requested.strip().casefold()
    return any(
        normalized_request == normalized_range
        or normalized_request.startswith(f"{normalized_range}-")
        for accepted in accepted_languages
        if (normalized_range := accepted.strip().casefold())
    )


def _is_authorized(settings: WorkerSettings, authorization: str | None) -> bool:
    return not settings.api_key or authorization == f"Bearer {settings.api_key}"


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
