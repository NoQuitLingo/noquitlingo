"""Bound hosted live sessions before opening a provider connection.

Fund work before sending it. PCM and submitted text are counted on the server;
neither playback acknowledgements nor learning time are receipts.
"""

import asyncio
from dataclasses import replace
from decimal import Decimal
import time

from app.models.usage.pricing import FeatureLimits, PriceProfile
from app.services.usage.runtime import UsageRuntime, durable_cleanup, get_usage_runtime
from app.services.usage.service import pcm16_reservation_bounds, usage_error
from app.services.core.observability import ApplicationError
from app.services.voice.realtime_caption.models import (
    CaptionMode,
    CaptionProviderSettings,
)
from app.services.voice.realtime_caption.providers.fun_asr import (
    FunAsrRealtimeCaptionAdapter,
    FunAsrRealtimeCaptionSession,
    FunAsrTaskFailed,
)
from app.services.voice.shared.errors import ProviderTimeoutError, VoiceError
from app.services.usage.errors import usage_error_event

CAPTION_WINDOW_SECONDS = 60
CAPTION_DRAIN_SECONDS = 8.0


class UsageVoiceError(VoiceError):
    def __init__(self, error):
        self.error = error
        self.code = error.code
        self.scope = "session"
        self.retryable = error.retryable
        self.safe_message = error.safe_message
        RuntimeError.__init__(self, self.safe_message)

    def as_protocol_dict(self, *, utterance_id=None):
        payload = {**usage_error_event(self.error), "scope": self.scope}
        if utterance_id is not None:
            payload["utterance_id"] = utterance_id
        return payload


def _denial(code, **kwargs):
    return UsageVoiceError(usage_error(code, **kwargs))


def hosted_caption_profile(
    runtime: UsageRuntime,
    feature: str,
    provider_id: str,
    settings: CaptionProviderSettings,
    *,
    mode: CaptionMode | None = None,
) -> tuple[PriceProfile, FeatureLimits, int]:
    """Match the actual adapter destination, never an operator profile name.

    Both discovery and admission use this local check. runtime.profile binds the
    configured provider account and verifies price/FX without reserving usage.
    """
    endpoint, model = settings.destination
    profile, limits = runtime.profile(
        feature,
        provider=provider_id,
        endpoint=endpoint,
        protocol="live_session",
        model=model,
    )
    # The ledger reserves whole seconds, while the PCM byte limit uses milliseconds.
    seconds = min(
        limits.max_duration_seconds or 0, (limits.max_input_units or 0) // 1000
    )
    if (
        feature == "realtime_captions"
        and mode == "dictation"
        and limits.dictation_max_seconds is not None
    ):
        seconds = min(seconds, limits.dictation_max_seconds)
    if (
        profile.binding.endpoint != endpoint
        or profile.usage_contract != "pcm16_duration_v1"
        or not {meter.name for meter in profile.meters}
        <= {"audio_seconds", "connection_seconds"}
        or not runtime.service.paid_enabled
        or limits.unit != "milliseconds"
        or not seconds
        or not limits.max_output_units
    ):
        raise usage_error("temporarily_unavailable", feature=feature)
    return profile, limits, seconds


def _binding(adapter, settings):
    provider = adapter.provider_id
    if provider == "gemini":
        return (
            provider,
            "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
            settings.model,
        )
    if provider == "deepgram_flux":
        return provider, "wss://api.deepgram.com/v2/speak", settings.model
    if provider == "qwen_tts_realtime":
        host = (
            "dashscope.aliyuncs.com"
            if settings.region == "china"
            else "dashscope-intl.aliyuncs.com"
        )
        return provider, f"wss://{host}/api-ws/v1/realtime", settings.model
    raise _denial("temporarily_unavailable")


async def open_metered_session(
    feature,
    adapter,
    settings,
    metadata,
    *,
    max_seconds=None,
    before_open=None,
    caption_mode: CaptionMode | None = None,
):
    try:
        return await _open_metered_session(
            feature,
            adapter,
            settings,
            metadata,
            max_seconds=max_seconds,
            before_open=before_open,
            caption_mode=caption_mode,
        )
    except ApplicationError as exc:
        raise UsageVoiceError(exc) from exc


async def _open_metered_session(
    feature, adapter, settings, metadata, *, max_seconds, before_open, caption_mode
):
    runtime = get_usage_runtime()
    if not runtime.hosted:
        if before_open is not None:
            await before_open()
        return await adapter.open(settings, metadata)
    if feature in {"realtime_captions", "audio_transcription"}:
        profile, limits, duration_limit = hosted_caption_profile(
            runtime, feature, adapter.provider_id, settings, mode=caption_mode
        )
    else:
        provider, endpoint, model = _binding(adapter, settings)
        profile, limits = runtime.profile(
            feature,
            provider=provider,
            endpoint=endpoint,
            protocol="live_session",
            model=model,
        )
        duration_limit = limits.max_duration_seconds or 0
    duration = min(max_seconds or 86400, duration_limit)
    names = {meter.name for meter in profile.meters}
    if not duration or not limits.max_input_units or not limits.max_output_units:
        raise _denial("temporarily_unavailable", feature=feature)
    if feature == "realtime_conversation":
        expected = {
            "text_input_tokens",
            "text_output_tokens",
            "audio_input_tokens",
            "audio_output_tokens",
        }
        if profile.usage_contract != "gemini_live_bounded_v1" or names != expected:
            raise _denial("temporarily_unavailable", feature=feature)
        turns = limits.max_attempts_per_operation
        if turns is None:
            raise _denial("temporarily_unavailable", feature=feature)
        # Automatic VAD can produce turns without a client end-input message.
        # Bound generated tokens at the upstream and terminate after this many
        # provider turns. Reserve repeated retained context at every response.
        windows = profile.binding.allowed_options.get("context_window_tokens", ())
        if len(windows) != 1 or not windows[0].isdigit() or int(windows[0]) <= 0:
            raise _denial("temporarily_unavailable", feature=feature)
        context_tokens = int(windows[0])
        turns += 1  # Include a turn already in flight when the terminal is observed.
        quantities = {
            name: context_tokens * turns
            if "input" in name
            else limits.max_output_units * turns
            for name in names
        }
        if len(settings.system_instruction.encode("utf-8")) > limits.max_input_units:
            raise _denial("temporarily_unavailable", feature=feature)
        settings = replace(settings, max_output_tokens=limits.max_output_units)
    elif feature == "interactive_speech":
        if provider == "qwen_tts_realtime" and profile.billing_entity != "utterance":
            raise _denial("temporarily_unavailable", feature=feature)
        if (
            profile.usage_contract != "interactive_unicode_v1"
            or not names <= {"billable_characters", "connection_seconds"}
            or "billable_characters" not in names
        ):
            raise _denial("temporarily_unavailable", feature=feature)
        quantities = {
            name: limits.max_input_units
            if name == "billable_characters"
            else duration + 15
            for name in names
        }
    else:
        if feature == "audio_transcription" and max_seconds and duration < max_seconds:
            # A prepared window must be accepted in full, never partially sent.
            raise _denial("quota_exhausted", feature=feature)
        quantities = pcm16_reservation_bounds(names, duration)
    context = await runtime.context(feature, voice=True)
    product = (
        limits.max_input_units if feature == "interactive_speech" else duration * 1000
    )
    # Connection-priced sessions must remain funded for their full lifetime.
    pcm_task = (
        feature == "realtime_captions"
        and adapter.provider_id == "fun_asr"
        and names == {"audio_seconds"}
    )
    renewable = pcm_task and caption_mode == "continuous"
    if renewable:
        initial = min(duration, CAPTION_WINDOW_SECONDS)
        quantities = {"audio_seconds": initial}
        product = initial * 1000
    attempt = await runtime.reserve(context, profile, quantities, product_units=product)
    if feature == "realtime_captions":
        funded = attempt.product_units // 1000
        duration = (
            min(duration, attempt.caption_available_seconds or funded)
            if renewable
            else funded
        )
        quantities = pcm16_reservation_bounds(names, funded)
    try:
        await runtime.service.start(
            attempt.id, timeout_seconds=min(86400, duration + 30)
        )
    except BaseException:
        await durable_cleanup(runtime.service.cancel_unsubmitted(attempt.id))
        raise
    try:
        if before_open is not None:
            await before_open()
        runtime.service.require_current_policy()
    except BaseException:
        await durable_cleanup(
            runtime.service.cancel_unsubmitted(attempt.id, before_handoff=True)
        )
        raise
    # Only the real PCM-only Fun-ASR adapter exposes a non-billable handshake
    # boundary. Other adapters remain potentially billable from open onward.
    submitted = True

    def before_run_task():
        nonlocal submitted
        runtime.service.require_current_policy()
        submitted = True

    try:
        if pcm_task and isinstance(adapter, FunAsrRealtimeCaptionAdapter):
            submitted = False
            source = await adapter.open(
                settings, metadata, before_run_task=before_run_task
            )
        else:
            source = await adapter.open(settings, metadata)
    except BaseException as exc:
        if submitted:
            await durable_cleanup(
                runtime.service.uncertain(
                    attempt.id,
                    terminated=pcm_task and isinstance(exc, FunAsrTaskFailed),
                )
            )
        else:
            await durable_cleanup(
                runtime.service.cancel_unsubmitted(attempt.id, before_handoff=True)
            )
        raise
    return MeteredLiveSession(
        source,
        runtime,
        attempt,
        feature,
        limits,
        quantities,
        duration,
        profile,
        context,
        before_renewed_audio=before_open,
        caption_drain_seconds=CAPTION_DRAIN_SECONDS if pcm_task else 0,
    )


class MeteredLiveSession:
    def __init__(
        self,
        source,
        runtime,
        attempt,
        feature,
        limits,
        bounds,
        duration,
        profile,
        context,
        *,
        before_renewed_audio=None,
        caption_drain_seconds=0,
    ):
        self.source, self.runtime, self.attempt = source, runtime, attempt
        self.before_renewed_audio = before_renewed_audio
        self.feature, self.limits, self.bounds = feature, limits, bounds
        self.deadline = time.monotonic() + duration
        # Only PCM-only caption tasks may drain after the funded input deadline.
        # Never extend the PCM ceiling or a connection-priced session.
        self.caption_drain_seconds = caption_drain_seconds
        self.close_deadline = self.deadline + caption_drain_seconds
        self.duration = duration
        self.bytes_sent = self.characters = self.output_bytes = self.turns = 0
        self.completed = False
        self.failed = False
        self.closed = False
        self.observed = None
        self.pending_usage = None
        self.profile, self.context = profile, context
        self.attempt_settled = False
        self.utterance_characters = 0
        self.close_lock = asyncio.Lock()
        self.stop_timer = asyncio.Event()
        self.timer = asyncio.create_task(self._expire())

    async def _expire(self):
        try:
            async with asyncio.timeout(self.close_deadline - time.monotonic()):
                await self.stop_timer.wait()
        except TimeoutError:
            await self.close()

    def _check_time(self):
        if self.closed or time.monotonic() >= self.deadline:
            raise _denial("quota_exhausted", feature=self.feature)

    async def send_audio(self, audio):
        self._check_time()
        if len(audio) % 2 or self.bytes_sent + len(audio) > min(
            self.duration * 32000, self.limits.max_input_units * 32
        ):
            raise _denial("quota_exhausted", feature=self.feature)
        # The caption module serializes input frames. Never hand the provider a
        # frame crossing the current bound until the larger hold has committed.
        if self.feature == "realtime_captions":
            funded = self.bounds.get("audio_seconds", self.duration)
            required = (self.bytes_sent + len(audio) + 31999) // 32000
            if required > funded:
                target = min(
                    self.duration, max(required, funded + CAPTION_WINDOW_SECONDS)
                )
                try:
                    seconds = await self.runtime.service.extend_caption(
                        self.attempt.id, target
                    )
                    self.bounds["audio_seconds"] = seconds
                    if seconds < required:
                        raise _denial("quota_exhausted", feature=self.feature)
                    if self.before_renewed_audio is not None:
                        await self.before_renewed_audio()
                    self.runtime.service.require_current_policy()
                except ApplicationError as exc:
                    raise UsageVoiceError(exc) from exc
                self._check_time()
        # Count before submission: a timeout cannot prove that the frame was rejected.
        self.bytes_sent += len(audio)
        self.completed = False
        await self.source.send_audio(audio)

    async def finish_input(self):
        if self.closed or time.monotonic() >= self.close_deadline:
            raise _denial("quota_exhausted", feature=self.feature)
        return await self.source.finish_input()

    async def interrupt(self, **kwargs):
        return await self.source.interrupt(**kwargs)

    async def events(self):
        try:
            async with asyncio.timeout(max(0, self.close_deadline - time.monotonic())):
                async for event in self.source.events():
                    name = type(event).__name__
                    if name == "ConversationUsage":
                        quantities = event.quantities
                        if any(
                            k not in self.bounds
                            or not isinstance(v, int)
                            or isinstance(v, bool)
                            or v < 0
                            for k, v in quantities.items()
                        ) or set(quantities) != set(self.bounds):
                            raise _denial(
                                "temporarily_unavailable", feature=self.feature
                            )
                        # Live metadata describes the current response, including
                        # retained prompt context. Repeated snapshots in one turn
                        # replace the target; equal receipts in different turns add.
                        self.pending_usage = quantities
                        continue
                    if name == "CaptionProviderTerminal":
                        self.completed = True
                        if self.feature == "realtime_captions":
                            # A client may resume as soon as it sees completion.
                            # Release the old hold and voice slot before that ack.
                            await self.close()
                            await durable_cleanup(
                                self.runtime.service.finish(self.context.operation_id)
                            )
                    if name == "ConversationResponseTerminal":
                        self.turns += 1
                        self.completed = event.status == "completed"
                        if self.pending_usage is None:
                            self.failed = True
                        else:
                            self.observed = {
                                key: (self.observed or {}).get(key, 0) + value
                                for key, value in self.pending_usage.items()
                            }
                            self.pending_usage = None
                            await durable_cleanup(
                                self.runtime.service.settle(
                                    self.attempt.id,
                                    quantities=self.observed,
                                    product_units=(self.bytes_sent + 31) // 32,
                                    final=False,
                                )
                            )
                            if any(
                                self.observed[k] > self.bounds[k] for k in self.observed
                            ):
                                raise _denial("quota_exhausted", feature=self.feature)
                    audio = getattr(event, "pcm16_24khz_mono", b"")
                    self.output_bytes += len(audio)
                    if self.output_bytes > self.limits.max_output_units * 48000:
                        raise _denial("quota_exhausted", feature=self.feature)
                    yield event
                    if self.turns >= self.limits.max_attempts_per_operation:
                        return
                if self.closed and not self.completed:
                    raise _denial("quota_exhausted", feature=self.feature)
        except TimeoutError as exc:
            self.failed = True
            if self.caption_drain_seconds:
                raise ProviderTimeoutError("Caption terminal timed out") from exc
            raise
        except GeneratorExit:
            if not self.completed:
                self.failed = True
            raise
        except ApplicationError as exc:
            self.failed = True
            raise UsageVoiceError(exc) from exc
        except BaseException:
            self.failed = True
            raise

    async def stream_utterance(self, request, text_chunks, cancellation):
        self._check_time()
        self.turns += 1
        if self.turns > self.limits.max_attempts_per_operation:
            raise _denial("quota_exhausted", feature=self.feature)
        self.completed = False
        if self.attempt_settled:
            try:
                self.attempt = await self.runtime.reserve(
                    self.context,
                    self.profile,
                    self.bounds,
                    product_units=self.limits.max_input_units,
                )
            except ApplicationError as exc:
                raise UsageVoiceError(exc) from exc
            try:
                await self.runtime.service.start(
                    self.attempt.id,
                    timeout_seconds=min(
                        86400, max(1, int(self.deadline - time.monotonic()) + 30)
                    ),
                )
            except BaseException as exc:
                await durable_cleanup(
                    self.runtime.service.cancel_unsubmitted(self.attempt.id)
                )
                if isinstance(exc, ApplicationError):
                    raise UsageVoiceError(exc) from exc
                raise
            self.attempt_settled = False
        self.utterance_characters = 0

        async def text():
            async for chunk in text_chunks:
                self._check_time()
                if self.characters + len(chunk) > self.limits.max_input_units:
                    raise _denial("quota_exhausted", feature=self.feature)
                self.characters += len(chunk)
                self.utterance_characters += len(chunk)
                yield chunk

        try:
            async with asyncio.timeout(max(0, self.deadline - time.monotonic())):
                async for chunk in self.source.stream_utterance(
                    request, text(), cancellation
                ):
                    self.output_bytes += len(chunk)
                    if self.output_bytes > self.limits.max_output_units:
                        raise _denial("quota_exhausted", feature=self.feature)
                    yield chunk
            self.completed = not cancellation.is_cancelled
            if self.completed and self.profile.billing_entity == "utterance":
                quantities = {
                    key: self.utterance_characters
                    if key == "billable_characters"
                    else self.bounds[key]
                    for key in self.bounds
                }
                await durable_cleanup(
                    self.runtime.service.settle(
                        self.attempt.id,
                        quantities=quantities,
                        product_units=self.utterance_characters,
                        evidence="estimated",
                    )
                )
                self.attempt_settled = True
        except BaseException:
            self.failed = True
            raise

    async def _retain_uncertain(self):
        # A matching terminal proves execution ended even if the provider
        # failed or local cleanup interrupted settlement. Keep every money
        # and product hold until a receipt establishes the final amount.
        terminated = (
            self.feature == "realtime_captions"
            and self.caption_drain_seconds > 0
            and isinstance(self.source, FunAsrRealtimeCaptionSession)
            and self.source.termination_confirmed
        )
        await durable_cleanup(
            self.runtime.service.uncertain(self.attempt.id, terminated=terminated)
        )

    async def close(self):
        async with self.close_lock:
            if self.closed:
                return
            self.closed = True
            self.stop_timer.set()
            try:
                async with asyncio.timeout(10):
                    await self.source.close()
                if self.attempt_settled:
                    return
                if self.failed or not self.completed:
                    await self._retain_uncertain()
                    return
                if self.feature == "realtime_conversation":
                    if self.observed is None or self.pending_usage is not None:
                        await durable_cleanup(
                            self.runtime.service.uncertain(self.attempt.id)
                        )
                        return
                    quantities = self.observed
                    evidence = "provider_reported"
                else:
                    quantities = {
                        name: self.characters
                        if name == "billable_characters"
                        else str(Decimal(self.bytes_sent) / Decimal(32000))
                        if name == "audio_seconds"
                        else self.bounds[name]
                        for name in self.bounds
                    }
                    evidence = (
                        "estimated"
                        if self.profile.status in {"beta_estimate", "fixed_estimate"}
                        or "connection_seconds" in quantities
                        else "authoritative_duration"
                    )
                product = (
                    self.characters
                    if self.feature == "interactive_speech"
                    else (self.bytes_sent + 31) // 32
                )
                await durable_cleanup(
                    self.runtime.service.settle(
                        self.attempt.id,
                        quantities=quantities,
                        product_units=product,
                        evidence=evidence,
                    )
                )
            except BaseException:
                await self._retain_uncertain()
                raise
