"""Finite HTTP synthesis: fund submitted characters and retain stream ownership."""

import asyncio

from app.services.usage.runtime import durable_cleanup, get_usage_runtime
from app.services.usage.service import usage_error
from app.services.voice.speech_synthesis.base import SynthesisStream
from app.services.voice.speech_synthesis.providers.kitten import (
    KITTEN_MODEL_ID,
    KITTEN_SYNTHESIS_URL,
)


def synthesis_binding(adapter, request):
    provider = adapter.provider_id
    if provider == "deepgram":
        return (
            provider,
            "https://api.deepgram.com/v1/speak",
            request.voice.voice_id or adapter._default_voice_id,
        )
    if provider == "edge":
        return (
            provider,
            "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1",
            request.voice.voice_id or adapter._default_voice_id,
        )
    if provider == "kitten":
        return provider, KITTEN_SYNTHESIS_URL, KITTEN_MODEL_ID
    if provider == "worker":
        readiness = adapter._cached_readiness
        if readiness:
            endpoint = adapter._base_url + "/v1/synthesize"
            runtime = get_usage_runtime()
            local_id = getattr(runtime.settings, "USAGE_LOCAL_SPEECH_WORKER_ID", "")
            if local_id:
                endpoint = "local://speech/" + local_id
            return provider, endpoint, readiness.model_id
    raise usage_error("temporarily_unavailable", feature="paid_speech")


async def synthesize_with_usage(adapter, request, *, reference_audio=None):
    runtime = get_usage_runtime()
    if not runtime.hosted:
        return await adapter.synthesize(request, reference_audio=reference_audio)
    provider, endpoint, model = synthesis_binding(adapter, request)
    profile, limits = runtime.profile(
        "paid_speech",
        provider=provider,
        endpoint=endpoint,
        protocol="speech_synthesis",
        model=model,
    )
    if (
        profile.usage_contract != "tts_unicode_v1"
        or {m.name for m in profile.meters} != {"billable_characters"}
        or reference_audio is not None
        or request.voice.mode not in {"default", "preset"}
        or any(
            getattr(request.controls, name) is not None
            for name in ("instruction", "speaking_rate", "target_duration_ms")
        )
        or not limits.max_input_units
        or len(request.text) > limits.max_input_units
    ):
        raise usage_error("temporarily_unavailable", feature="paid_speech")
    quantities = {"billable_characters": len(request.text)}
    context = await runtime.context("paid_speech", voice=True)
    attempt = await runtime.reserve(
        context, profile, quantities, product_units=len(request.text)
    )
    try:
        await runtime.service.start(
            attempt.id,
            timeout_seconds=min(86400, (limits.max_duration_seconds or 120) + 65),
        )
    except BaseException:
        await durable_cleanup(runtime.service.cancel_unsubmitted(attempt.id))
        raise
    try:
        async with asyncio.timeout(60):
            source = await adapter.synthesize(request, reference_audio=reference_audio)
    except BaseException:
        await durable_cleanup(runtime.service.uncertain(attempt.id))
        raise
    complete = False

    async def chunks():
        nonlocal complete
        size = 0
        try:
            async with asyncio.timeout(limits.max_duration_seconds or 120):
                async for chunk in source.chunks:
                    size += len(chunk)
                    if not limits.max_output_units or size > limits.max_output_units:
                        raise usage_error(
                            "temporarily_unavailable", feature="paid_speech"
                        )
                    yield chunk
            await durable_cleanup(
                runtime.service.settle(
                    attempt.id,
                    quantities=quantities,
                    product_units=len(request.text),
                    evidence="estimated",
                )
            )
            complete = True
        finally:
            await source.aclose()

    async def close():
        try:
            await source.aclose()
        finally:
            if not complete:
                await durable_cleanup(runtime.service.uncertain(attempt.id))

    return SynthesisStream(info=source.info, chunks=chunks(), close_callback=close)
