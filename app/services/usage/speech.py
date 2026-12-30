"""Finite HTTP synthesis: fund submitted characters and retain stream ownership."""

import asyncio
from asyncio import sleep
from time import monotonic

from app.services.core.observability import ApplicationError
from app.services.usage.runtime import current_scope, durable_cleanup, get_usage_runtime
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


def _synthesis_profile(runtime, adapter, request, reference_audio):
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
    return profile, limits


async def _admit_synthesis(runtime, adapter, request, reference_audio, quantities):
    started = monotonic()
    deadline = None
    attempt = None

    async def claim():
        nonlocal attempt
        try:
            context = await runtime.context("paid_speech", voice=True)
            if deadline is not None and monotonic() >= deadline:
                return
            attempt = await runtime.reserve(
                context, profile, quantities, product_units=len(request.text)
            )
        except ApplicationError as exc:
            if exc.code != "usage.concurrency_limited":
                raise

    try:
        while True:
            service = runtime.service
            profile, limits = _synthesis_profile(
                runtime, adapter, request, reference_audio
            )
            if deadline is not None:
                deadline = min(deadline, started + limits.queue_wait_seconds)
                if monotonic() >= deadline:
                    raise usage_error("concurrency_limited", feature="paid_speech")
            # Finish the short SQL claim on cancellation so the scope owns any
            # committed operation and we can release an unsubmitted hold below.
            await durable_cleanup(claim())
            if attempt is not None:
                break
            if deadline is None:
                deadline = started + limits.queue_wait_seconds
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise usage_error("concurrency_limited", feature="paid_speech")
            # Only the ledger sees capacity released by other processes. Neither
            # a transaction nor a paid reservation spans this cancellable wait.
            await sleep(min(0.2, remaining))
            scope = current_scope.get()
            if scope is not None:
                async with scope.lock:
                    # Only a rolled-back begin is free to change policy versions.
                    if not scope.contexts:
                        scope.admission_service = None

        if deadline is not None and monotonic() >= deadline:
            raise usage_error("concurrency_limited", feature="paid_speech")
        await service.start(
            attempt.id,
            timeout_seconds=min(86400, (limits.max_duration_seconds or 120) + 65),
        )
    except BaseException:
        if attempt is not None:
            await durable_cleanup(service.cancel_unsubmitted(attempt.id))
        raise
    return service, attempt, limits


async def synthesize_with_usage(adapter, request, *, reference_audio=None):
    runtime = get_usage_runtime()
    if not runtime.hosted:
        return await adapter.synthesize(request, reference_audio=reference_audio)
    quantities = {"billable_characters": len(request.text)}
    service, attempt, limits = await _admit_synthesis(
        runtime, adapter, request, reference_audio, quantities
    )
    try:
        async with asyncio.timeout(60):
            source = await adapter.synthesize(request, reference_audio=reference_audio)
    except BaseException:
        await durable_cleanup(service.uncertain(attempt.id))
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
                service.settle(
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
                await durable_cleanup(service.uncertain(attempt.id))

    return SynthesisStream(info=source.info, chunks=chunks(), close_callback=close)
