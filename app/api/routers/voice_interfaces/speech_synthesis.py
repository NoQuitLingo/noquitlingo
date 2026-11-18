"""Product speech-synthesis HTTP interface."""

import asyncio
from collections.abc import AsyncIterator
import logging
import time
import uuid

from anyio import CancelScope
from fastapi import APIRouter, Depends, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import StreamingResponse
from fastapi.routing import APIRoute
from starlette.types import Receive, Scope, Send

from app.api.deps.auth import get_current_user_id
from app.models.voice.speech_synthesis_schemas import (
    SpeechSynthesisProvidersResponse,
    SpeechSynthesisRequestBody,
)
from app.services.core.observability import ApplicationError
from app.services.voice.speech_synthesis.configured import (
    speech_synthesis_service,
)
from app.services.voice.speech_synthesis.errors import SpeechSynthesisError
from app.services.voice.speech_synthesis.service import SpeechSynthesisService

logger = logging.getLogger(__name__)

_ERROR_STATUS = {
    "invalid_request": 422,
    "unsupported_capability": 422,
    "synthesis_disabled": 503,
    "provider_not_configured": 503,
    "protocol_mismatch": 503,
    "capacity_exhausted": 429,
    "provider_unavailable": 503,
    "provider_timeout": 504,
    "synthesis_failed": 502,
}

_ERROR_CODES = {
    "invalid_request": "speech.synthesis.request_invalid",
    "unsupported_capability": "speech.synthesis.capability_unsupported",
    "synthesis_disabled": "speech.synthesis.disabled",
    "provider_not_configured": "speech.synthesis.provider_not_configured",
    "protocol_mismatch": "speech.synthesis.protocol_mismatch",
    "capacity_exhausted": "speech.synthesis.capacity_exhausted",
    "provider_unavailable": "speech.synthesis.provider_unavailable",
    "provider_timeout": "speech.synthesis.provider_timeout",
    "synthesis_failed": "speech.synthesis.failed",
}

_ERROR_SAFE_MESSAGES = {
    "invalid_request": "The speech synthesis request is invalid.",
    "unsupported_capability": "The requested speech option is unavailable.",
    "synthesis_disabled": "Speech synthesis is disabled.",
    "provider_not_configured": "Speech synthesis is not configured.",
    "protocol_mismatch": "The speech service is incompatible with this request.",
    "capacity_exhausted": "The speech service is busy. Try again shortly.",
    "provider_unavailable": "The speech service is temporarily unavailable.",
    "provider_timeout": "The speech service timed out.",
    "synthesis_failed": "Speech audio could not be generated.",
}


class _ProviderClosingStreamingResponse(StreamingResponse):
    """Close the provider iterator for both ASGI disconnect signalling modes."""

    def __init__(self, *args, close_callback, **kwargs):  # type: ignore[no-untyped-def]
        super().__init__(*args, **kwargs)
        self._close_callback = close_callback

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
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


def _application_error(
    code: str,
    *,
    retry_after_seconds: int | None = None,
) -> ApplicationError:
    status_code = _ERROR_STATUS.get(code, 502)
    headers = (
        {"Retry-After": str(retry_after_seconds)}
        if retry_after_seconds is not None
        else None
    )
    return ApplicationError(
        code=_ERROR_CODES.get(code, "speech.synthesis.failed"),
        status_code=status_code,
        safe_message=_ERROR_SAFE_MESSAGES.get(
            code, "Speech audio could not be generated."
        ),
        retryable=status_code in {429, 502, 503, 504},
        headers=headers,
    )


class _SpeechSynthesisRoute(APIRoute):
    """Keep request-schema failures inside the capability's error contract."""

    def get_route_handler(self):
        route_handler = super().get_route_handler()

        async def speech_synthesis_route_handler(request: Request):
            try:
                return await route_handler(request)
            except RequestValidationError as exc:
                raise _application_error("invalid_request") from exc

        return speech_synthesis_route_handler


router = APIRouter(
    prefix="/api/speech-synthesis",
    tags=["Speech Synthesis"],
    route_class=_SpeechSynthesisRoute,
)


def get_speech_synthesis_service() -> SpeechSynthesisService:
    return speech_synthesis_service


@router.get("/providers", response_model=SpeechSynthesisProvidersResponse)
async def list_speech_synthesis_providers(
    user_id: str = Depends(get_current_user_id),
    service: SpeechSynthesisService = Depends(get_speech_synthesis_service),
) -> SpeechSynthesisProvidersResponse:
    _ = user_id
    return SpeechSynthesisProvidersResponse(
        default_provider=(
            service.provider_id
            if service.provider_id in {"edge", "deepgram", "kitten", "worker"}
            else None
        ),
        providers=list(service.available_provider_ids),
    )


@router.post("")
async def synthesize_speech(
    payload: SpeechSynthesisRequestBody,
    user_id: str = Depends(get_current_user_id),
    service: SpeechSynthesisService = Depends(get_speech_synthesis_service),
):
    _ = user_id
    request_id = uuid.uuid4().hex[:12]
    started_at = time.monotonic()
    domain_request = payload.to_domain()
    requested_controls = sorted(
        name
        for name in ("instruction", "speaking_rate", "target_duration_ms")
        if getattr(domain_request.controls, name) is not None
    )
    try:
        stream = (
            await service.synthesize(domain_request, provider_id=payload.provider)
            if payload.provider is not None
            else await service.synthesize(domain_request)
        )
    except SpeechSynthesisError as exc:
        logger.warning(
            "speech_synthesis request_id=%s status=failed provider=%s "
            "error_code=%s text_chars=%s voice_mode=%s controls=%s "
            "output_format=%s reference_audio_bytes=0 latency_ms=%.1f",
            request_id,
            payload.provider or service.provider_id,
            exc.code,
            len(domain_request.text),
            domain_request.voice.mode,
            ",".join(requested_controls) or "none",
            domain_request.output_format,
            (time.monotonic() - started_at) * 1000,
        )
        raise _application_error(
            exc.code,
            retry_after_seconds=exc.retry_after_seconds,
        ) from exc

    headers = {
        "X-Accel-Buffering": "no",
        "X-Lumora-Synthesis-Provider": stream.info.provider_id,
        "X-Lumora-Synthesis-Request-Id": request_id,
    }
    if stream.info.model_id:
        headers["X-Lumora-Synthesis-Model"] = stream.info.model_id
    if stream.info.sample_rate_hz is not None:
        headers["X-Lumora-Audio-Sample-Rate-Hz"] = str(stream.info.sample_rate_hz)
    if stream.info.channels is not None:
        headers["X-Lumora-Audio-Channels"] = str(stream.info.channels)

    async def instrumented_chunks() -> AsyncIterator[bytes]:
        emitted_bytes = 0
        first_audio_ms: float | None = None
        status = "cancelled"
        error_code = "none"
        try:
            async for chunk in stream.chunks:
                if first_audio_ms is None:
                    first_audio_ms = (time.monotonic() - started_at) * 1000
                emitted_bytes += len(chunk)
                yield chunk
            status = "completed"
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            status = "failed"
            error_code = (
                exc.code if isinstance(exc, SpeechSynthesisError) else "stream_error"
            )
            raise
        finally:
            await stream.aclose()
            log = logger.warning if status == "failed" else logger.info
            log(
                "speech_synthesis request_id=%s status=%s provider=%s "
                "engine=%s engine_version=%s model=%s model_revision=%s "
                "protocol_version=%s voice_mode=%s controls=%s output_format=%s "
                "text_chars=%s reference_audio_bytes=0 queue_wait_ms=%s "
                "first_audio_ms=%s total_latency_ms=%.1f bytes_emitted=%s "
                "error_code=%s",
                request_id,
                status,
                stream.info.provider_id,
                stream.info.engine_id or "unknown",
                stream.info.engine_version or "unknown",
                stream.info.model_id or "unknown",
                stream.info.model_revision or "unknown",
                stream.info.protocol_version or "unknown",
                domain_request.voice.mode,
                ",".join(requested_controls) or "none",
                domain_request.output_format,
                len(domain_request.text),
                stream.info.queue_wait_ms
                if stream.info.queue_wait_ms is not None
                else "unknown",
                f"{first_audio_ms:.1f}" if first_audio_ms is not None else "none",
                (time.monotonic() - started_at) * 1000,
                emitted_bytes,
                error_code,
            )

    return _ProviderClosingStreamingResponse(
        instrumented_chunks(),
        media_type=stream.info.media_type,
        headers=headers,
        close_callback=stream.aclose,
    )
