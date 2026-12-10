"""Publisher-enclosure transcription, with hosted admission when applicable."""

import asyncio
import logging

from starlette.concurrency import run_in_threadpool

from app.models.usage.pricing import FUN_ASR_PUBLISHER_USAGE_CONTRACT
from app.services.content.podcast.podcast_duration_probe import (
    PodcastDurationUnavailable,
    publisher_audio_milliseconds,
    validate_public_publisher_enclosure,
)
from app.services.core.observability import ApplicationError
from app.services.transcription import fun_asr_file
from app.services.transcription.aliyun_bailian import AliyunBailianTranscriptionEngine
from app.services.transcription.schemas import AudioInput
from app.services.usage.runtime import get_usage_runtime, owned_usage_scope
from app.services.usage.service import usage_error
from app.services.usage.submission import admitted_attempt

logger = logging.getLogger(__name__)
_FEATURE = "audio_transcription"


def supports_publisher_transcription(provider: str | None, model: str | None) -> bool:
    return (provider or "").strip().lower() == "aliyun_official" and (
        (model or "").strip() or fun_asr_file.MODEL
    ) == fun_asr_file.MODEL


def _publisher_source_error(
    episode_id: int, exc: PodcastDurationUnavailable
) -> ApplicationError:
    logger.info(
        "podcast.transcription.publisher_source_unavailable episode_id=%s reason=%s",
        episode_id,
        exc.reason,
    )
    return ApplicationError(
        code="podcast.transcription.retry.later"
        if exc.transient
        else "podcast.transcription.not.started",
        status_code=502 if exc.transient else 422,
        safe_message="Transcription did not start. Try again later."
        if exc.transient
        else "Transcription did not start.",
        retryable=exc.transient,
        expected=True,
    )


async def transcribe_publisher_episode(
    *,
    episode_id: int,
    url: str,
    rss_duration_seconds: int | None,
    owner: str | None,
    job_id: str | None,
):
    runtime = get_usage_runtime()
    config = runtime.settings
    unavailable = usage_error("temporarily_unavailable", feature=_FEATURE)
    api_key = config.TRANSCRIPTION_REMOTE_API_KEY.strip()
    if not api_key or not owner or not job_id:
        raise unavailable
    if not runtime.hosted:
        try:
            source = await validate_public_publisher_enclosure(url)
        except PodcastDurationUnavailable as exc:
            raise _publisher_source_error(episode_id, exc) from None
        engine = AliyunBailianTranscriptionEngine(
            api_key=api_key, model=fun_asr_file.MODEL
        )
        return await run_in_threadpool(engine.transcribe, AudioInput.from_url(source))

    if not runtime.service.paid_enabled:
        raise unavailable
    base = config.TRANSCRIPTION_ALIYUN_BASE_URL
    binding = dict(
        provider="aliyun_official",
        endpoint=f"{base}{fun_asr_file.ALIYUN_FILE_TRANSCRIPTION_PATH}",
        protocol=fun_asr_file.PROTOCOL,
        model=fun_asr_file.MODEL,
    )
    profile, limits = runtime.profile(_FEATURE, **binding)
    if (
        profile.usage_contract != FUN_ASR_PUBLISHER_USAGE_CONTRACT
        or profile.billing_entity != "task"
        or {meter.name for meter in profile.meters} != {"audio_seconds"}
        or limits.unit != "milliseconds"
        or not limits.max_input_units
        or not limits.max_duration_seconds
        or not limits.max_output_units
    ):
        raise unavailable

    try:
        estimated_ms = await publisher_audio_milliseconds(url, rss_duration_seconds)
    except PodcastDurationUnavailable as exc:
        raise _publisher_source_error(episode_id, exc) from None
    if estimated_ms > min(limits.max_input_units, limits.max_duration_seconds * 1000):
        raise usage_error("quota_exhausted", feature=_FEATURE)

    # Distinct job IDs allow a new explicit attempt after a known outcome.
    # The stable episode fingerprint prevents retries while any task may still run.
    async with owned_usage_scope(
        owner, f"podcast:{job_id}", {"publisher_episode": episode_id}, runtime=runtime
    ):
        async with admitted_attempt(
            _FEATURE,
            **binding,
            quantities={"audio_seconds": str(fun_asr_file.MAX_BILLABLE_SECONDS)},
            product_units=estimated_ms,
            runtime=runtime,
            timeout_seconds=fun_asr_file.WAIT_SECONDS + 60,
        ) as submission:
            receipt = await fun_asr_file.submit_and_read(
                base, api_key, url, on_submitted=submission.provider_reference
            )
            await submission.settle(
                receipt.quantities, product_units=receipt.original_milliseconds
            )

    # Billing evidence is independent of publication (including output limits).
    result = await asyncio.to_thread(
        AliyunBailianTranscriptionEngine.parse_transcription_payload, receipt.payload
    )
    if len(result.full_text.encode("utf-8")) > limits.max_output_units:
        raise unavailable
    return result
