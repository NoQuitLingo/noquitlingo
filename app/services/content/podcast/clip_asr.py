"""One bounded, consent-checked Clip request to the selected recording adapter."""

import httpx

from app.config import Settings
from app.core.outbound_tls import verified_env_tls_context
from app.services.asr import AsrRoute, resolve_asr_route
from app.services.asr.recordings import ClipRecognition, prepare_recording
from app.services.voice.shared.errors import (
    ProviderAuthError,
    ProviderProtocolError,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)


def resolve_clip_asr(config: Settings) -> AsrRoute | None:
    return resolve_asr_route(config, "clip")


def _client(proxy: str | None) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=httpx.Timeout(20, connect=5),
        proxy=proxy,
        verify=verified_env_tls_context(),
        trust_env=True,
        follow_redirects=False,
    )


async def recognize_clip(route: AsrRoute, pcm: bytes) -> ClipRecognition:
    from app.services.core.ai_consent import require_live_consent

    request = prepare_recording(route, pcm)
    try:
        client = _client(route.proxy)
    except (ValueError, ImportError, OSError):
        raise ProviderUnavailableError() from None
    try:
        async with client:
            # Recheck after audio preparation and immediately before sending it.
            await require_live_consent(("clip",), destination=route.destination)
            async with client.stream(
                "POST", route.endpoint, **request.options
            ) as response:
                if response.status_code in (401, 403):
                    raise ProviderAuthError()
                if response.status_code == 429:
                    raise ProviderRateLimitedError()
                if response.status_code != 200:
                    raise ProviderUnavailableError()
                if (
                    response.headers.get("Content-Encoding", "identity").lower()
                    != "identity"
                ):
                    raise ProviderProtocolError()
                body = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=16 * 1024):
                    if len(body) + len(chunk) > request.max_bytes:
                        raise ProviderProtocolError()
                    body.extend(chunk)
                return request.decode(body)
    except httpx.TimeoutException:
        raise ProviderTimeoutError() from None
    except httpx.HTTPError:
        raise ProviderUnavailableError() from None
