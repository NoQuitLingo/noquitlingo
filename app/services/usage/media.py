"""Finite OCR and synchronous ASR bridges with server-verified media bounds."""

import asyncio
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path
import shutil
import tempfile
import time

from app.services.asr import AsrRoute, resolve_asr_route
from app.services.content.podcast.transcription_capabilities import staging_base_url
from app.services.usage.runtime import (
    current_scope,
    get_usage_runtime,
    owned_usage_scope,
)
from app.services.usage.service import usage_error
from app.services.usage.submission import admitted_attempt

MAX_AUDIO_BYTES = 600 * 1024 * 1024


@asynccontextmanager
async def media_job_scope(owner, key, *, value=None):
    runtime = get_usage_runtime()
    if not runtime.hosted:
        yield
    else:
        if not owner or not key:
            raise usage_error("temporarily_unavailable")
        async with owned_usage_scope(str(owner), str(key), value or {"job": str(key)}):
            yield


def verified_audio_milliseconds(path, max_milliseconds):
    """Decode every frame with bounded memory; metadata duration is insufficient."""
    import av

    if not max_milliseconds or path.stat().st_size > MAX_AUDIO_BYTES:
        raise usage_error("temporarily_unavailable", feature="audio_transcription")
    elapsed = Decimal(0)
    deadline = time.monotonic() + 120
    with av.open(str(path)) as container:
        streams = list(container.streams.audio)
        if len(streams) != 1:
            raise usage_error("temporarily_unavailable", feature="audio_transcription")
        for frame in container.decode(streams[0]):
            if not frame.sample_rate or time.monotonic() > deadline:
                raise usage_error(
                    "temporarily_unavailable", feature="audio_transcription"
                )
            elapsed += Decimal(frame.samples) * 1000 / Decimal(frame.sample_rate)
            if elapsed > max_milliseconds:
                raise usage_error("quota_exhausted", feature="audio_transcription")
    if elapsed <= 0:
        raise usage_error("temporarily_unavailable", feature="audio_transcription")
    return int(elapsed.to_integral_value(rounding="ROUND_CEILING"))


async def _download(audio, destination):
    from app.services.content.podcast.podcast_transcription_service import (
        send_upstream_request_with_retry,
    )

    client = response = None
    try:
        client, response = await send_upstream_request_with_retry(
            method="GET",
            audio_url=audio.source_url,
            headers={"Accept-Encoding": "identity"},
            episode_id=0,
        )
        response.raise_for_status()
        size = 0
        with destination.open("wb") as output:
            async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                size += len(chunk)
                if size > MAX_AUDIO_BYTES:
                    raise usage_error(
                        "temporarily_unavailable", feature="audio_transcription"
                    )
                await asyncio.to_thread(output.write, chunk)
    finally:
        if response is not None:
            await response.aclose()
        if client is not None:
            await client.aclose()


def file_provider(route: AsrRoute) -> str:
    """Stable tariff identifiers are not operator-selected profile names."""
    return {"aliyun": "aliyun_official", "worker": "worker", "local": "local_asr"}[
        route.provider
    ]


def require_hosted_file_route(runtime, route: AsrRoute) -> None:
    # A changed setting may deny admission, never redirect an already queued job.
    if (
        route.feature != "podcast_transcription"
        or route.protocol != "file_transcription"
        or resolve_asr_route(runtime.settings, "podcast_transcription") != route
    ):
        raise usage_error("temporarily_unavailable", feature="audio_transcription")


def _engine_binding(engine, route: AsrRoute | None):
    from app.services.transcription.aliyun_bailian import (
        AliyunBailianTranscriptionEngine,
    )
    from app.services.transcription.remote import RemoteTranscriptionEngine

    if isinstance(
        engine, (AliyunBailianTranscriptionEngine, RemoteTranscriptionEngine)
    ):
        # Request-supplied Audiobook credentials do not establish a hosted binding.
        if not route or not route.api_key or route.api_key != engine.api_key:
            raise usage_error("temporarily_unavailable", feature="audio_transcription")
        if isinstance(engine, AliyunBailianTranscriptionEngine):
            actual = ("aliyun", engine.submission_endpoint, engine.model)
        else:
            actual = ("worker", engine.remote_url, "transcription-worker-v1")
        if actual != (route.provider, route.endpoint, route.model):
            raise usage_error("temporarily_unavailable", feature="audio_transcription")
        return file_provider(route), route.endpoint, route.model
    # Only known in-process engines can qualify as trusted local compute.
    module = type(engine).__module__
    if (route is None or route.provider == "local") and module in {
        "app.services.transcription.faster_whisper_engine",
        "app.services.transcription.sensevoice",
        "app.services.transcription.aligned_asr_engine",
    }:
        if route is not None:
            return file_provider(route), route.endpoint, route.model
        return "local_asr", "local://transcription/" + engine.name, engine.name
    raise usage_error("temporarily_unavailable", feature="audio_transcription")


def metered_transcribe_sync(engine, audio, *, route: AsrRoute | None = None):
    """Called in the existing ASR worker; SQL always runs on the owning loop."""
    runtime = get_usage_runtime()
    if not runtime.hosted:
        return engine.transcribe(audio)
    scope = current_scope.get()
    if scope is None or scope.closed or not scope.account_key:
        raise usage_error("temporarily_unavailable", feature="audio_transcription")
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        pass
    else:
        raise RuntimeError("Synchronous transcription must run in its worker")

    def on_loop(awaitable):
        return asyncio.run_coroutine_threadsafe(awaitable, scope.loop).result()

    async def configuration():
        if route is not None:
            require_hosted_file_route(runtime, route)
        provider, endpoint, model = _engine_binding(engine, route)
        profile, limits = runtime.profile(
            "audio_transcription",
            provider=provider,
            endpoint=endpoint,
            protocol="file_transcription",
            model=model,
        )
        if (
            profile.binding.endpoint != endpoint
            or profile.usage_contract != "verified_audio_duration_v1"
            or profile.billing_entity != "task"
            or limits.unit != "milliseconds"
            or {m.name for m in profile.meters} != {"audio_seconds"}
        ):
            raise usage_error("temporarily_unavailable", feature="audio_transcription")
        return provider, endpoint, model, limits

    provider, endpoint, model, limits = on_loop(configuration())
    if provider == "aliyun_official":
        base_url = staging_base_url(runtime.settings, route)
        if not base_url:
            raise usage_error("temporarily_unavailable", feature="audio_transcription")
    if audio.requested_language is not None:
        # Reject before downloading/staging an input or opening a paid attempt.
        engine.recognition_language(audio)
    from app.services.transcription import AudioInput

    with tempfile.TemporaryDirectory(prefix="usage-audio-") as directory:
        suffix = Path(getattr(audio, "_local_path", None) or "audio.wav").suffix
        path = Path(directory) / ("audio" + suffix)
        local = getattr(audio, "_local_path", None)
        if local is not None:
            if Path(local).stat().st_size > MAX_AUDIO_BYTES:
                raise usage_error(
                    "temporarily_unavailable", feature="audio_transcription"
                )
            shutil.copyfile(local, path)
        else:
            on_loop(_download(audio, path))
        milliseconds = verified_audio_milliseconds(
            path,
            min(limits.max_input_units or 0, (limits.max_duration_seconds or 0) * 1000),
        )
        quantities = {"audio_seconds": str(Decimal(milliseconds) / 1000)}
        staged = None
        submitted_audio = AudioInput.from_file(
            path, requested_language=audio.requested_language
        )
        if provider == "aliyun_official":
            from fastapi import UploadFile
            from app.services.content.podcast.podcast_transcription_service import (
                stage_mobile_transcription_upload,
                cleanup_transcription_artifact,
            )

            with path.open("rb") as source:
                staged = on_loop(
                    stage_mobile_transcription_upload(
                        file=UploadFile(source, filename=path.name),
                        episode_id=0,
                        user_id=scope.account_key,
                        base_url=base_url,
                    )
                )
            submitted_audio = AudioInput.from_url(
                staged.audio_url, requested_language=audio.requested_language
            )
        manager = admitted_attempt(
            "audio_transcription",
            provider=provider,
            endpoint=endpoint,
            protocol="file_transcription",
            model=model,
            quantities=quantities,
            product_units=milliseconds,
            runtime=runtime,
            timeout_seconds=3600,
        )
        submission = None
        succeeded = False
        try:
            submission = on_loop(manager.__aenter__())
            if provider in {"aliyun_official", "worker"}:
                result = engine.transcribe(
                    submitted_audio,
                    on_submitted=lambda key: on_loop(
                        submission.provider_reference(key)
                    ),
                )
            else:
                result = engine.transcribe(submitted_audio)
            if (
                not limits.max_output_units
                or len(result.full_text.encode("utf-8")) > limits.max_output_units
            ):
                raise usage_error(
                    "temporarily_unavailable", feature="audio_transcription"
                )
            on_loop(
                submission.settle(
                    quantities,
                    product_units=milliseconds,
                    evidence="authoritative_duration",
                )
            )
            succeeded = True
            return result
        finally:
            if submission is not None:
                on_loop(manager.__aexit__(None, None, None))
            # An uncertain provider may still be fetching staged bytes. Retain the
            # expiring artifact until completion/reconciliation rather than delete it.
            if staged is not None and (succeeded or submission is None):
                cleanup_transcription_artifact(staged.file_path)


async def scan_with_usage(provider, image, media_type, **kwargs):
    runtime = get_usage_runtime()
    if not runtime.hosted:
        return await provider.scan_image(image, media_type, **kwargs)
    from app.services.content.ocr.paddle_vl_normalizer import PADDLE_VL_MODEL
    from app.services.content.ocr.paddle_vl_official_api import (
        API_JOB_URL,
        PaddleOcrVlOfficialApiProvider,
    )
    from app.services.content.ocr.paddle_vl_local import PaddleOcrVlLocalProvider

    if isinstance(provider, PaddleOcrVlOfficialApiProvider):
        binding = (
            "paddle_official",
            API_JOB_URL,
            PADDLE_VL_MODEL,
        )
    elif isinstance(provider, PaddleOcrVlLocalProvider):
        binding = ("paddle_local", "local://ocr/paddle", PADDLE_VL_MODEL)
    else:
        raise usage_error("temporarily_unavailable", feature="ocr")
    name, endpoint, model = binding
    profile, limits = runtime.profile(
        "ocr", provider=name, endpoint=endpoint, protocol="ocr_page", model=model
    )
    if profile.usage_contract != "ocr_page_v1" or {m.name for m in profile.meters} != {
        "pages"
    }:
        raise usage_error("temporarily_unavailable", feature="ocr")
    from io import BytesIO
    from PIL import Image

    def dimensions():
        from app.services.content.ocr.providers import ContentOcrFileInput

        source = (
            image.path
            if isinstance(image, ContentOcrFileInput)
            else image
            if isinstance(image, (str, Path))
            else BytesIO(image)
        )
        with Image.open(source) as decoded:
            width, height = decoded.size
            decoded.verify()
        return width * height

    pixels = await asyncio.to_thread(dimensions)
    if not limits.max_input_units or pixels > limits.max_input_units:
        raise usage_error("quota_exhausted", feature="ocr")
    async with admitted_attempt(
        "ocr",
        provider=name,
        endpoint=endpoint,
        protocol="ocr_page",
        model=model,
        quantities={"pages": 1},
        product_units=1,
        runtime=runtime,
        timeout_seconds=min(86400, (limits.max_duration_seconds or 120) + 30),
    ) as submission:
        async with asyncio.timeout(limits.max_duration_seconds or 120):
            result = await provider.scan_image(
                image,
                media_type,
                **(
                    {"usage_submission": submission}
                    if name == "paddle_official"
                    else {}
                ),
                **kwargs,
            )
        await submission.settle({"pages": 1}, product_units=1, evidence="estimated")
        return result
