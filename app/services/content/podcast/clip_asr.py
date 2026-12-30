"""One bounded, consent-checked Clip request to the selected recording adapter."""

from decimal import Decimal
from functools import partial

import httpx

from app.config import Settings
from app.core.outbound_tls import verified_env_tls_context
from app.services.asr import (
    PODCAST_CLIP_FEATURE,
    AsrRoute,
    hosted_clip_limits,
    resolve_asr_route,
)
from app.services.asr.recordings import (
    ClipRecognition,
    RecordingRequest,
    prepare_recording,
)
from app.services.usage.service import usage_error
from app.services.usage.submission import admitted_attempt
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
    from app.services.usage.runtime import get_usage_runtime

    runtime = get_usage_runtime()
    limits = hosted_clip_limits(runtime, route) if runtime.hosted else None
    if limits is not None:
        # Fifteen media seconds can be 5–30 seconds of post-speed PCM. Measure
        # the actual mono 16 kHz PCM16 passed to the WAV writer, after any retiming.
        if len(pcm) % 2 or not 5 * 32_000 <= len(pcm) <= 31 * 32_000:
            raise ProviderProtocolError()
        if len(pcm) > min(
            limits.max_input_units * 32, limits.max_duration_seconds * 32_000
        ):
            raise usage_error("quota_exhausted", feature=PODCAST_CLIP_FEATURE)

    request = prepare_recording(route, pcm)
    try:
        client = _client(route.proxy)
    except (ValueError, ImportError, OSError):
        raise ProviderUnavailableError() from None
    quantities = {"audio_seconds": str(Decimal(len(pcm)) / 32_000)}
    async with (
        client,
        admitted_attempt(
            PODCAST_CLIP_FEATURE,
            provider=route.provider,
            endpoint=route.endpoint,
            protocol=route.protocol,
            model=route.model,
            quantities=quantities,
            product_units=1,
            runtime=runtime,
            voice=True,
            timeout_seconds=60,
            authorize=partial(
                require_live_consent, ("clip",), destination=route.destination
            ),
        ) as submission,
    ):
        result = await _send(client, route, request)
        if submission is not None:
            await submission.settle(quantities, product_units=1, evidence="estimated")

    if limits is not None:
        # A successful provider call is billable even if its output cannot be used.
        try:
            output_bytes = len(result.text.encode("utf-8"))
        except UnicodeEncodeError:
            raise ProviderProtocolError() from None
        if output_bytes > limits.max_output_units:
            raise usage_error("temporarily_unavailable", feature=PODCAST_CLIP_FEATURE)
    return result


async def _send(
    client: httpx.AsyncClient, route: AsrRoute, request: RecordingRequest
) -> ClipRecognition:
    try:
        async with client.stream("POST", route.endpoint, **request.options) as response:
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
