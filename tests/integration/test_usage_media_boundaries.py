# ruff: noqa: F811 -- reuse the real SQLite/PostgreSQL fixture
"""Media submission contracts, independent of live credentials and prices."""

import asyncio
from dataclasses import replace
from datetime import timedelta
import io
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
import wave

import httpx
import pytest
import sqlalchemy as sa

from app.asr_config import parse_asr_profiles
from app.config import Settings
from app.services.asr import resolve_asr_route
from app.models.usage.orm import UsageAttempt, UsageBucket, UsagePause, UsageSubject
from app.models.usage.pricing import (
    FUN_ASR_PUBLISHER_USAGE_CONTRACT,
    PriceCatalog,
    UsagePolicy,
)
from app.services.core.observability import ApplicationError
from app.services.transcription import fun_asr_file
from app.services.transcription.base import TranscriptionError
from app.services.usage import live, media, publisher_transcription, speech
from app.services.usage.recovery import reconcile_once
from app.services.usage.runtime import UsageRuntime, owned_usage_scope
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
)
from app.services.voice.realtime_caption.models import CaptionProviderTerminal
from app.services.voice.realtime_caption.module import (
    RealtimeCaptionLimits,
    RealtimeCaptionModule,
)
from app.services.voice.realtime_caption.providers.fun_asr import (
    FunAsrRealtimeCaptionAdapter,
)
from app.services.voice.shared.errors import ProviderUnavailableError
from app.services.voice.shared.profiles import ProviderSessionMetadata
from app.services.voice.speech_synthesis.base import (
    SynthesisRequest,
    VoiceSelection,
    SynthesisControls,
)
from app.services.voice.speech_synthesis.providers.deepgram import (
    DeepgramSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.kitten import (
    KittenSpeechSynthesisAdapter,
)
from tests.helpers.usage import text_profile
from tests.integration.test_usage_ledger import ledger  # noqa: F401
from tests.voice.captions._upstream import FakeUpstream, FunAsrUpstream
from tests.voice.captions.test_module import FakeConnection, FakeProviderSession

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


def _file_profiles(*, worker=False, file_host=""):
    if worker:
        values = {
            "ASR_JOBS_PROVIDER": "worker",
            "ASR_JOBS_ENDPOINT": "http://127.0.0.1:9191/api/transcribe",
        }
    else:
        values = {
            "ASR_JOBS_PROVIDER": "aliyun",
            "ASR_JOBS_WORKSPACE_HOST": "test-workspace.ap-southeast-1.maas.aliyuncs.com",
            "ASR_JOBS_FILE_HOST": file_host,
        }
    return parse_asr_profiles(
        {
            **values,
            "ASR_JOBS_API_KEY": "synthetic",
            "ASR_JOBS_FEATURES": "podcast_transcription",
        }
    )


def configure(
    ledger,
    monkeypatch,
    feature,
    provider,
    endpoint,
    model,
    contract,
    meters,
    *,
    protocol,
    unit="milliseconds",
    caption_estimate=None,
    budget_usd="100",
    **limits,
):
    service, sessions, _ = ledger
    profile = text_profile()
    profile.update(
        id="media",
        feature=feature,
        usage_contract=contract,
        billing_entity="session" if protocol == "live_session" else "task",
    )
    profile["binding"].update(
        provider=provider,
        endpoint=endpoint,
        requested_model=model,
        returned_models=[model],
        protocol=protocol,
    )
    if provider in {"aliyun", "aliyun_official", "fun_asr"}:
        profile["binding"]["region"] = "ap-southeast-1"
    if feature == "interactive_speech":
        profile["billing_entity"] = "utterance"
    if provider == "gemini":
        profile["binding"]["allowed_options"] = {"context_window_tokens": ["1000"]}
    profile["meters"] = [
        {
            "name": name,
            "unit": "tokens"
            if name.endswith("_tokens")
            else "seconds"
            if name.endswith("seconds")
            else "characters"
            if name == "billable_characters"
            else name,
            "rate": "1",
            "per_units": 1000,
            "quantity_kind": "decimal" if name.endswith("seconds") else "integer",
            "quantity_increment": "0.001" if name.endswith("seconds") else "1",
            "minimum_quantity": "0",
        }
        for name in meters
    ]
    if caption_estimate:
        if caption_estimate == "beta_estimate":
            profile["effective_until"] = "2026-11-01T00:00:00Z"
        profile.update(
            status=caption_estimate,
            billing_entity="task",
            rules_verified=False,
            max_work_verified=False,
        )
        profile["meters"][0].update(quantity_increment="1", minimum_quantity="1")
    catalog = PriceCatalog.model_validate_json(
        json.dumps({"version": "test", "profiles": [profile]})
    )
    policy = UsagePolicy.model_validate_json(
        json.dumps(
            {
                "version": "test",
                "budgets": {
                    f"{s}_{p}_usd": budget_usd
                    for s in ("user", "global")
                    for p in ("daily", "monthly")
                },
                "features": {
                    feature: {
                        "profile_ids": ["media"],
                        "unit": unit,
                        "daily": 100000,
                        "monthly": 1000000,
                        "starts_per_minute": 10,
                        "max_input_units": 10000,
                        "max_output_units": 100000,
                        "max_duration_seconds": 10,
                        "max_attempts_per_operation": 4,
                        **limits,
                    }
                },
            }
        )
    )
    service.configuration = type(service.configuration)(
        catalog, service.configuration.fx, policy, "media-test"
    )
    service.enabled_features = frozenset([feature])
    runtime = UsageRuntime(
        SimpleNamespace(
            USAGE_ENFORCEMENT="on",
            USAGE_PROVIDER_ACCOUNT_REF="test",
            ASR_PROFILES=_file_profiles(worker=provider == "worker")
            if feature == "audio_transcription"
            else parse_asr_profiles({}),
        )
    )
    runtime._service = service
    for module in (live, media, speech):
        monkeypatch.setattr(module, "get_usage_runtime", lambda: runtime)
    return runtime, sessions


class ByteStream(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"fake-mp3"


@pytest.mark.parametrize(
    ("adapter_type", "provider", "endpoint", "model", "voice"),
    [
        (
            DeepgramSpeechSynthesisAdapter,
            "deepgram",
            "https://api.deepgram.com/v1/speak",
            "test-voice",
            "test-voice",
        ),
        (
            KittenSpeechSynthesisAdapter,
            "kitten",
            "https://api.kittenml.com/v1/audio/speech",
            "kitten-tts-2-nano",
            "eleanor_en",
        ),
    ],
    ids=["deepgram", "kitten"],
)
async def test_synthesis_owns_stream_then_replay_cannot_resubmit(
    ledger, monkeypatch, adapter_type, provider, endpoint, model, voice
):
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "paid_speech",
        provider,
        endpoint,
        model,
        "tts_unicode_v1",
        ["billable_characters"],
        protocol="speech_synthesis",
        unit="characters",
    )
    calls = []

    async def upstream(request):
        calls.append(request)
        return httpx.Response(
            200, headers={"Content-Type": "audio/mpeg"}, stream=ByteStream()
        )

    adapter = adapter_type(
        api_key="synthetic",
        default_voice_id=voice,
        timeout_seconds=3,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(upstream)
        ),
    )
    request = SynthesisRequest("Hello你", None, VoiceSelection(), SynthesisControls())
    async with owned_usage_scope("1", "speech", "input", runtime=runtime):
        stream = await speech.synthesize_with_usage(adapter, request)
        async with sessions() as db:
            row = await db.scalar(sa.select(UsageAttempt))
            assert row.state == "submission_started" and row.capacity_held
        assert b"".join([c async for c in stream.chunks]) == b"fake-mp3"
        await stream.aclose()
    async with owned_usage_scope("1", "speech", "input", runtime=runtime):
        with pytest.raises(ApplicationError):
            await speech.synthesize_with_usage(adapter, request)
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert (row.state, row.capacity_held, row.settled_micro_usd) == (
            "settled",
            False,
            6000,
        )
        assert row.observed_quantities == {"billable_characters": 6}
    assert len(calls) == 1
    await adapter.aclose()


def _caption_resolver(workspace="metering", *, seconds=10):
    return ConfiguredRealtimeCaptionProfileResolver(
        Settings(
            _env_file=None,
            ASR_SPEECH_PROVIDER="aliyun",
            ASR_SPEECH_FEATURES="live_cc,dictation",
            ASR_SPEECH_API_KEY="synthetic",
            ASR_SPEECH_WORKSPACE_HOST=f"{workspace}.ap-southeast-1.maas.aliyuncs.com",
            REALTIME_CAPTION_MAX_SECONDS=5,
            REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS=seconds,
        )
    )


def _live_cc(ledger, monkeypatch, *, budget="100", daily=1800000):
    resolver = _caption_resolver(seconds=1800)
    profile = resolver.resolve("1", "continuous")
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "realtime_captions",
        profile.provider_id,
        *profile.settings.destination,
        "pcm16_duration_v1",
        ["audio_seconds"],
        protocol="live_session",
        caption_estimate="fixed_estimate",
        daily=daily,
        monthly=18000000,
        max_duration_seconds=1800,
        max_input_units=1800000,
        budget_usd=budget,
    )
    return runtime, sessions, resolver


async def test_fun_asr_releases_only_before_run_task(ledger, monkeypatch):
    runtime, sessions, resolver = _live_cc(ledger, monkeypatch)
    upstream = FakeUpstream()
    upstream.send = AsyncMock(side_effect=OSError("lost during send"))
    adapter = FunAsrRealtimeCaptionAdapter(
        connect=AsyncMock(side_effect=[OSError("handshake"), upstream])
    )
    for key, error in [("rejected", ProviderUnavailableError), ("ambiguous", OSError)]:
        async with owned_usage_scope("1", key, "input", runtime=runtime):
            with pytest.raises(error):
                await live.open_metered_session(
                    "realtime_captions",
                    adapter,
                    resolver.resolve("1", "continuous").settings,
                    ProviderSessionMetadata("s", "t", "1", "p", "test"),
                    caption_mode="continuous",
                )
    async with sessions() as db:
        rows = await db.execute(
            sa.select(UsageAttempt.state, UsageAttempt.capacity_held)
        )
        assert set(rows) == {("cancelled", False), ("uncertain", True)}
        daily = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "realtime_captions:daily")
        )
        assert (daily.used, daily.reserved) == (0, 60000)


@pytest.mark.parametrize(
    "end",
    [
        "deadline",
        "disconnect",
        "close",
        "write_error",
        "idle",
        "missing",
        "failed",
        "mismatch",
        "no_id",
    ],
)
async def test_caption_exit_drains_only_funded_pcm_and_requires_terminal_evidence(
    ledger, monkeypatch, end
):
    runtime, sessions, resolver = _live_cc(ledger, monkeypatch, daily=1000)
    upstream = FakeUpstream()
    finish = asyncio.Event()
    if end == "missing":
        monkeypatch.setattr(live, "CAPTION_DRAIN_SECONDS", 0.1)

    async def send(message):
        upstream.sent.append(message)
        if isinstance(message, bytes):
            return
        header = json.loads(message)["header"]
        if header["action"] == "run-task":
            await upstream.emit(
                {"header": {"event": "task-started", "task_id": header["task_id"]}}
            )
        else:
            assert header["action"] == "finish-task"
            finish.set()

    upstream.send = send
    module = RealtimeCaptionModule(
        adapters={
            "fun_asr": FunAsrRealtimeCaptionAdapter(
                connect=AsyncMock(return_value=upstream)
            )
        },
        profile_resolver=resolver,
        limits=RealtimeCaptionLimits(
            session_idle_timeout_seconds=0.1 if end == "idle" else 5
        ),
    )
    connection = FakeConnection()
    await connection.send_control(
        {"type": "session.start", "protocol_version": 1, "mode": "continuous"}
    )
    async with (
        owned_usage_scope("1", end, "input", runtime=runtime),
        asyncio.timeout(5),
    ):
        async with asyncio.TaskGroup() as group:
            group.create_task(module.run(connection, user_id="1"))
            await connection.wait_for_json("session.ready")
            await connection.send_audio(bytes(3200))
            if end == "write_error":
                connection.send_json = AsyncMock(
                    side_effect=OSError("client disconnected")
                )
            if end == "disconnect":
                await connection.incoming.put({"type": "websocket.disconnect"})
            elif end == "close":
                await connection.send_control({"type": "session.close"})
            elif end not in {"deadline", "idle"}:
                await connection.send_control({"type": "input.end"})
            await finish.wait()
            await connection.send_audio(bytes(3200))
            if end == "no_id":
                await upstream.emit({"header": {"event": "task-finished"}})
            elif end != "missing":
                task_id = json.loads(upstream.sent[0])["header"]["task_id"]
                await upstream.emit(
                    {
                        "header": {
                            "task_id": "other" if end == "mismatch" else task_id,
                            "event": "task-failed"
                            if end in {"failed", "mismatch"}
                            else "task-finished",
                        }
                    }
                )
    assert [x for x in upstream.sent if isinstance(x, bytes)] == [bytes(3200)]
    if end == "deadline":
        assert (await connection.wait_for_json("session.completed"))[
            "reason"
        ] == "max_duration"
    if end in {"missing", "idle"}:
        assert (await connection.wait_for_json("error"))["code"] == "provider_timeout"
    if end == "close":
        await connection.wait_for_json("session.closed")
    if end == "write_error":
        connection.send_json.assert_awaited_once()
    settled = end in {"deadline", "disconnect", "close", "write_error", "idle"}
    held = end in {"missing", "mismatch", "no_id"}
    async with sessions() as db:
        attempt = (await db.scalars(sa.select(UsageAttempt))).one()
        assert attempt.state == ("settled" if settled else "uncertain")
        assert attempt.capacity_held is held
        bucket = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "realtime_captions:daily")
        )
        assert (bucket.used, bucket.reserved) == ((100, 0) if settled else (0, 1000))
        assert await db.scalar(
            sa.select(sa.func.max(UsageSubject.active_voice))
        ) == int(held)
        assert await db.scalar(
            sa.select(sa.func.max(UsageBucket.reserved)).where(
                UsageBucket.meter.like("money:%")
            )
        ) == (0 if settled else 1000)


async def test_live_cc_extends_one_task_and_settles_only_submitted_pcm(
    ledger, monkeypatch
):
    runtime, sessions, resolver = _live_cc(ledger, monkeypatch, daily=93500)
    upstream = FunAsrUpstream({})
    adapter = FunAsrRealtimeCaptionAdapter(connect=AsyncMock(return_value=upstream))
    async with owned_usage_scope("1", "stream", "input", runtime=runtime):
        session = await live.open_metered_session(
            "realtime_captions",
            adapter,
            resolver.resolve("1", "continuous").settings,
            ProviderSessionMetadata("s", "t", "1", "p", "test"),
            caption_mode="continuous",
        )
        assert session.duration == 93
        await session.send_audio(bytes(59900 * 32))
        async with sessions() as db:
            attempt = (await db.scalars(sa.select(UsageAttempt))).one()
            assert (attempt.product_units, attempt.reserved_micro_usd) == (60000, 60000)
        await session.send_audio(bytes(200 * 32))
        async with sessions() as db:
            attempt = (await db.scalars(sa.select(UsageAttempt))).one()
            assert attempt.bounded_quantities == {"audio_seconds": 93}
            assert (attempt.product_units, attempt.reserved_micro_usd) == (93000, 93000)
            buckets = list(
                await db.scalars(
                    sa.select(UsageBucket).where(UsageBucket.meter.like("money:%"))
                )
            )
            assert len(buckets) == 4 and all(b.reserved == 93000 for b in buckets)
        await session.finish_input()
        assert isinstance(
            [e async for e in session.events()][-1], CaptionProviderTerminal
        )
        async with sessions() as db:
            attempt = (await db.scalars(sa.select(UsageAttempt))).one()
            assert attempt.settled_micro_usd == 61000 and not attempt.capacity_held
            daily = await db.scalar(
                sa.select(UsageBucket).where(
                    UsageBucket.meter == "realtime_captions:daily"
                )
            )
            assert (daily.used, daily.reserved) == (60100, 0)


async def test_concurrent_live_cc_renewals_share_only_the_unreserved_remainder(
    ledger, monkeypatch
):
    runtime, sessions, _ = _live_cc(ledger, monkeypatch, daily=150000)
    service = runtime.service
    service.capacity = replace(service.capacity, user_voice=2)
    attempts = []
    for key in ("a", "b"):
        op = await service.begin(
            account_key="1",
            feature="realtime_captions",
            idempotency_key=key,
            fingerprint=key,
            voice=True,
        )
        attempt = await service.reserve(
            op.id,
            attempt_key="1",
            profile_id="media",
            quantities={"audio_seconds": 60},
            product_units=60000,
        )
        await service.start(attempt.id)
        attempts.append(attempt.id)

    results = await asyncio.gather(
        *(service.extend_caption(id, 120) for id in attempts), return_exceptions=True
    )
    assert 90 in results
    denied = results[1 - results.index(90)]
    assert (
        isinstance(denied, ApplicationError) and denied.code == "usage.quota_exhausted"
    )
    assert await service.extend_caption(attempts[results.index(90)], 90) == 90
    async with sessions() as db:
        daily = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "realtime_captions:daily")
        )
        assert (daily.used, daily.reserved) == (0, 150000)


@pytest.mark.parametrize("blocked_by", ["budget", "rollover"])
async def test_unfunded_caption_frame_drains_prior_audio_before_error(
    ledger, monkeypatch, blocked_by
):
    runtime, sessions, resolver = _live_cc(
        ledger, monkeypatch, budget="0.06" if blocked_by == "budget" else "100"
    )
    now = runtime.service.clock().replace(hour=23, minute=59, second=50)
    runtime.service.clock = lambda: now
    upstream = FunAsrUpstream({})
    module = RealtimeCaptionModule(
        adapters={
            "fun_asr": FunAsrRealtimeCaptionAdapter(
                connect=AsyncMock(return_value=upstream)
            )
        },
        profile_resolver=resolver,
    )
    connection = FakeConnection()
    await connection.send_control(
        {"type": "session.start", "protocol_version": 1, "mode": "continuous"}
    )
    async with (
        owned_usage_scope("1", "denied", "input", runtime=runtime),
        asyncio.timeout(8),
        asyncio.TaskGroup() as group,
    ):
        group.create_task(module.run(connection, user_id="1"))
        ready = await connection.wait_for_json("session.ready")
        assert ready["limits"]["max_seconds"] == 1800
        if blocked_by == "rollover":
            now += timedelta(seconds=15)
        for _ in range(60):
            await connection.send_audio(bytes(32000))
        await connection.send_audio(bytes(2))
    assert sum(len(x) for x in upstream.sent if isinstance(x, bytes)) == 60 * 32000
    error = await connection.wait_for_json("error")
    assert error["code"] == "usage.quota_exhausted"
    async with sessions() as db:
        attempt = (await db.scalars(sa.select(UsageAttempt))).one()
        assert attempt.state == "settled" and attempt.settled_micro_usd == 60000
        assert not attempt.capacity_held
        assert await db.scalar(sa.select(sa.func.sum(UsageBucket.reserved))) == 0


async def test_caption_duration_is_server_pcm_and_terminal_releases_capacity(
    ledger, monkeypatch
):
    endpoint = "wss://metering.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference"
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "realtime_captions",
        "fun_asr",
        endpoint,
        "fun-asr-realtime",
        "pcm16_duration_v1",
        ["audio_seconds"],
        protocol="live_session",
    )

    async def events():
        yield CaptionProviderTerminal()

    source = SimpleNamespace(
        send_audio=AsyncMock(),
        finish_input=AsyncMock(),
        close=AsyncMock(),
        events=events,
    )
    adapter = SimpleNamespace(
        provider_id="fun_asr", open=AsyncMock(return_value=source)
    )
    mismatch = _caption_resolver("different").resolve("1", "continuous")
    async with owned_usage_scope("1", "failed-caption", "input", runtime=runtime):
        with pytest.raises(live.UsageVoiceError) as denial:
            await live.open_metered_session(
                "realtime_captions", adapter, mismatch.settings, None
            )
        assert denial.value.code == "usage.temporarily_unavailable"
        adapter.open.assert_not_awaited()

    settings = _caption_resolver().resolve("1", "continuous").settings
    async with owned_usage_scope("1", "caption", "input", runtime=runtime):
        session = await live.open_metered_session(
            "realtime_captions",
            adapter,
            settings,
            ProviderSessionMetadata("s", "t", "1", "p", "test"),
        )
        await session.send_audio(b"\0" * 40000)
        assert len([e async for e in session.events()]) == 1
        await session.close()
        await session.close()
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {"audio_seconds": "1.25"}
        assert row.settled_micro_usd == 1250 and not row.capacity_held
        bucket = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "realtime_captions:daily")
        )
        assert (bucket.used, bucket.reserved) == (1250, 0)
    assert source.close.await_count == 1


@pytest.mark.parametrize(
    ("daily", "monthly", "estimate"),
    [(10000, 100000, "beta_estimate"), (100000, 10000, "fixed_estimate")],
    ids=["day", "month"],
)
async def test_caption_modes_share_remaining_audio_after_a_clean_stop(
    ledger, monkeypatch, daily, monthly, estimate
):
    endpoint = "wss://metering.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference"
    model = "fun-asr-realtime"
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "realtime_captions",
        "fun_asr",
        endpoint,
        model,
        "pcm16_duration_v1",
        ["audio_seconds"],
        protocol="live_session",
        daily=daily,
        monthly=monthly,
        caption_estimate=estimate,
    )
    first, second = FakeProviderSession(), FakeProviderSession()
    adapter = SimpleNamespace(
        open=AsyncMock(side_effect=[first, second]), provider_id="fun_asr"
    )
    module = RealtimeCaptionModule(
        adapters={"fun_asr": adapter},
        profile_resolver=_caption_resolver(),
    )

    async def caption(key, mode, frames=(), *, provider=None, stop=False):
        connection = FakeConnection()
        await connection.send_control(
            {
                "type": "session.start",
                "protocol_version": 1,
                "mode": mode,
                "language": "auto",
            }
        )
        for size in frames:
            await connection.send_audio(b"\0" * size)
        if stop:
            await connection.send_control({"type": "input.end"})
        async with owned_usage_scope("1", key, "input", runtime=runtime):
            async with asyncio.timeout(5), asyncio.TaskGroup() as group:
                group.create_task(module.run(connection, user_id="1"))
                if provider:
                    await connection.wait_for_json("input.ended")
                    await provider.emit(CaptionProviderTerminal())
        return {
            message["type"]: message
            for kind, message in connection.output
            if kind == "json"
        }

    # 3.25 seconds sent by dictation leaves 6.75 seconds in the tighter window.
    dictation = await caption(
        "short-dictation", "dictation", [32000] * 3 + [8000], provider=first, stop=True
    )
    assert dictation["session.ready"]["limits"]["max_seconds"] == 5
    assert dictation["session.completed"]["reason"] == "client_stop"

    continuous = await caption(
        "remaining-live-cc", "continuous", [32000] * 5 + [24000, 16000], provider=second
    )
    assert continuous["session.ready"]["limits"]["max_seconds"] == 6
    assert continuous["session.completed"]["reason"] == "max_duration"
    assert sum(map(len, second.incoming_audio)) == 192000

    rejected = await caption("exhausted", "continuous")
    assert rejected["error"]["code"] == "usage.quota_exhausted"
    assert adapter.open.await_count == 2
    async with sessions() as db:
        cost_and_evidence = await db.execute(
            sa.select(UsageAttempt.settled_micro_usd, UsageAttempt.evidence).order_by(
                UsageAttempt.settled_micro_usd
            )
        )
        assert cost_and_evidence.all() == [(4000, "estimated"), (6000, "estimated")]
        daily_bucket = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "realtime_captions:daily")
        )
        assert (daily_bucket.used, daily_bucket.reserved) == (9250, 0)


async def test_interactive_speech_reserves_all_text_and_preserves_limit_error(
    ledger, monkeypatch
):
    from app.services.voice.speech_synthesis.interactive.models import (
        QwenTTSRealtimeSettings,
        QwenRegion,
        CancellationSignal,
    )

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "interactive_speech",
        "qwen_tts_realtime",
        "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
        "test-tts",
        "interactive_unicode_v1",
        ["billable_characters"],
        protocol="live_session",
        unit="characters",
        max_input_units=5,
    )
    accepted = []

    async def utterance(request, chunks, cancellation):
        async for text in chunks:
            accepted.append(text)
            yield b"\0\0"

    source = SimpleNamespace(stream_utterance=utterance, close=AsyncMock())
    adapter = SimpleNamespace(
        provider_id="qwen_tts_realtime", open=AsyncMock(return_value=source)
    )
    settings = QwenTTSRealtimeSettings(QwenRegion.CHINA, None, "test-tts", "voice")

    async def text():
        yield "hello"
        yield "!"

    async with owned_usage_scope("1", "interactive", "input", runtime=runtime):
        session = await live.open_metered_session(
            "interactive_speech", adapter, settings, None
        )
        with pytest.raises(live.UsageVoiceError) as failure:
            _ = [
                chunk
                async for chunk in session.stream_utterance(
                    None, text(), CancellationSignal.create()
                )
            ]
        assert failure.value.as_protocol_dict()["code"] == "usage.quota_exhausted"
        await session.close()
    assert accepted == ["hello"]
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.state == "uncertain" and row.capacity_held


@pytest.fixture
def short_audio(tmp_path):
    path = tmp_path / "audio.wav"
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\0" * 40000)
    return path


async def test_verified_audio_worker_stores_job_reference_and_ignores_asr_duration(
    ledger, monkeypatch, short_audio
):
    from app.services.transcription import AudioInput
    from app.services.transcription.remote import RemoteTranscriptionEngine

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "audio_transcription",
        "worker",
        "http://127.0.0.1:9191/api/transcribe",
        "transcription-worker-v1",
        "verified_audio_duration_v1",
        ["audio_seconds"],
        protocol="file_transcription",
    )
    requests = []

    def upstream(request):
        requests.append(request)
        if request.method == "POST":
            return httpx.Response(200, json={"job_id": "fake-task"})
        return httpx.Response(
            200,
            json={
                "status": "completed",
                "result": {"segments": [], "full_text": "hello", "duration": 0.01},
            },
        )

    original_client = httpx.Client
    monkeypatch.setattr(
        httpx,
        "Client",
        lambda **kwargs: original_client(transport=httpx.MockTransport(upstream)),
    )
    engine = RemoteTranscriptionEngine(
        "http://127.0.0.1:9191/api/transcribe", api_key="synthetic"
    )
    route = resolve_asr_route(runtime.settings, "podcast_transcription")
    async with owned_usage_scope("1", "denied", "input", runtime=runtime):
        for wrong in (
            RemoteTranscriptionEngine(route.endpoint, api_key="other-key"),
            RemoteTranscriptionEngine(
                "https://other.invalid/api/transcribe", api_key=route.api_key
            ),
        ):
            with pytest.raises(ApplicationError):
                await asyncio.to_thread(
                    media.metered_transcribe_sync,
                    wrong,
                    AudioInput.from_file(short_audio),
                    route=route,
                )
    assert not requests
    async with owned_usage_scope("1", "asr", "input", runtime=runtime):
        result = await asyncio.to_thread(
            media.metered_transcribe_sync,
            engine,
            AudioInput.from_file(short_audio),
            route=route,
        )
    assert result.full_text == "hello" and len(requests) == 2
    assert all(req.headers["Authorization"] == "Bearer synthetic" for req in requests)
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {"audio_seconds": "1.25"}
        assert row.product_units == 1250 and row.provider_request_id == "fake-task"
        assert row.settled_micro_usd == 1250


async def test_aliyun_attempt_recovers_only_with_its_original_endpoint_and_account(
    ledger, monkeypatch, short_audio
):
    from app.services.content.podcast import podcast_transcription_service as podcast
    from app.services.transcription import (
        AudioInput,
        TranscriptionError,
        engine_for_route,
    )
    from app.services.usage.recovery import reconcile_once

    base_url = "https://test-workspace.ap-southeast-1.maas.aliyuncs.com/api/v1"
    submit_url = f"{base_url}/services/audio/asr/transcription"
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "audio_transcription",
        "aliyun_official",
        submit_url,
        "fun-asr",
        "verified_audio_duration_v1",
        ["audio_seconds"],
        protocol="file_transcription",
    )
    route = resolve_asr_route(runtime.settings, "podcast_transcription")
    runtime.settings.TRANSCRIPTION_STAGING_PUBLIC_BASE_URL = "https://app.invalid"
    monkeypatch.setattr(
        podcast,
        "stage_mobile_transcription_upload",
        AsyncMock(
            return_value=SimpleNamespace(audio_url="https://app.invalid/audio.wav")
        ),
    )

    engine = engine_for_route(route)

    def accepted_but_result_lost(_audio, *, on_submitted):
        on_submitted("saved-aliyun-task")
        raise TranscriptionError("result lost", engine=engine.name)

    monkeypatch.setattr(engine, "transcribe", accepted_but_result_lost)
    async with owned_usage_scope("1", "aliyun-lost-task", "input", runtime=runtime):
        with pytest.raises(TranscriptionError, match="result lost"):
            await asyncio.to_thread(
                media.metered_transcribe_sync,
                engine,
                AudioInput.from_file(short_audio),
                route=route,
            )

    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.state == "uncertain" and row.capacity_held
        assert row.price_snapshot["profile"]["binding"]["endpoint"] == submit_url

    requests = []

    def upstream(request):
        requests.append(
            (request.method, str(request.url), request.headers["Authorization"])
        )
        return httpx.Response(
            200,
            json={
                "output": {"task_id": "saved-aliyun-task", "task_status": "SUCCEEDED"}
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        for profiles in (
            parse_asr_profiles({}),
            _file_profiles(worker=True),
            _file_profiles(file_host="dashscope-intl.aliyuncs.com"),
        ):
            runtime.settings.ASR_PROFILES = profiles
            assert await reconcile_once(runtime, client=client) == 0
        runtime.settings.ASR_PROFILES = _file_profiles()
        runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "different-account"
        assert await reconcile_once(runtime, client=client) == 0
        assert requests == []

        runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "test"
        assert await reconcile_once(runtime, client=client) == 1

    assert requests == [
        ("GET", f"{base_url}/tasks/saved-aliyun-task", "Bearer synthetic")
    ]
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.state == "settled" and row.settled_micro_usd == 1250
        assert not row.capacity_held


@pytest.fixture
def publisher_runtime(ledger, monkeypatch):
    base = "https://test-workspace.ap-southeast-1.maas.aliyuncs.com/api/v1"
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "audio_transcription",
        "aliyun_official",
        base + fun_asr_file.ALIYUN_FILE_TRANSCRIPTION_PATH,
        "fun-asr",
        FUN_ASR_PUBLISHER_USAGE_CONTRACT,
        ["audio_seconds"],
        protocol="publisher_url_transcription",
        max_duration_seconds=100,
        max_input_units=100000,
    )
    monkeypatch.setattr(publisher_transcription, "get_usage_runtime", lambda: runtime)
    return runtime, sessions


@pytest.mark.parametrize("mode", ["complete", "recover", "money_overrun"])
async def test_publisher_hold_and_settlement_use_distinct_meters(
    publisher_runtime, monkeypatch, mode
):
    runtime, sessions = publisher_runtime
    route = resolve_asr_route(runtime.settings, "podcast_transcription")
    base = "https://test-workspace.ap-southeast-1.maas.aliyuncs.com/api/v1"
    url = "https://1.1.1.1/enclosure.mp3?original=1"
    signed_result = "https://dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com/test.json?sig=redacted"
    task_id = "provider-task"
    calls = []
    valid_receipt = mode != "recover"
    billed_seconds = 43201 if mode == "money_overrun" else 44

    async def provider(request):
        request_url = str(request.url)
        calls.append((request.method, request_url))
        if request.method == "POST":
            assert request_url == base + "/services/audio/asr/transcription"
            assert request.headers["X-DashScope-Async"] == "enable"
            assert request.headers["Authorization"] == "Bearer synthetic"
            assert json.loads(request.content) == {
                "model": "fun-asr",
                "input": {"file_urls": [url]},
                "parameters": {"channel_id": [0]},
            }
            async with sessions() as db:
                row = await db.scalar(sa.select(UsageAttempt))
                assert row.state == "submission_started"
                assert row.bounded_quantities == {"audio_seconds": "43200"}
                assert (
                    row.product_units == 60_000 and row.reserved_micro_usd == 43_200_000
                )
            return httpx.Response(200, json={"output": {"task_id": task_id}})
        if request_url == f"{base}/tasks/{task_id}":
            assert request.headers["Authorization"] == "Bearer synthetic"
            async with sessions() as db:
                row = await db.scalar(sa.select(UsageAttempt))
                assert row.provider_request_id == task_id
            return httpx.Response(
                200,
                json={
                    "output": {
                        "task_status": "SUCCEEDED",
                        "task_id": task_id,
                        "results": [
                            {
                                "transcription_url": signed_result,
                                "subtask_status": "SUCCEEDED",
                            }
                        ],
                    },
                    "usage": {"duration": billed_seconds},
                },
            )
        assert request_url == signed_result  # no publisher GET; no stage URL
        assert "Authorization" not in request.headers
        result = {
            "properties": {"original_duration": 60500},
            "transcripts": [{"text": "Hello."}],
        }
        if valid_receipt:
            result["properties"]["original_duration_in_milliseconds"] = 60500
        return httpx.Response(200, json=result)

    def client(*, proxy=None):
        return httpx.AsyncClient(transport=httpx.MockTransport(provider))

    monkeypatch.setattr(fun_asr_file, "_client", client)
    inputs = {"route": route, "episode_id": 7, "url": url, "rss_duration_seconds": 60}
    if mode == "recover":
        with pytest.raises(TranscriptionError, match="source duration"):
            await publisher_transcription.transcribe_publisher_episode(
                **inputs, job_id="first", owner="1"
            )
        with pytest.raises(ApplicationError) as conflict:
            await publisher_transcription.transcribe_publisher_episode(
                **inputs, job_id="second", owner="2"
            )
        assert conflict.value.code == "usage.operation_conflict"
        async with sessions() as db:
            row = await db.scalar(sa.select(UsageAttempt))
            assert row.state == "uncertain" and row.capacity_held
            assert row.observed_quantities is None
        async with client() as poll:
            runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "other"
            assert await reconcile_once(runtime, client=poll) == 0
            runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "test"
            assert len(calls) == 3
            assert (
                await reconcile_once(runtime, client=poll) == 0
            )  # no guessed settlement
            valid_receipt = True
            assert await reconcile_once(runtime, client=poll) == 1
            assert await reconcile_once(runtime, client=poll) == 0
    else:
        result = await publisher_transcription.transcribe_publisher_episode(
            **inputs, job_id="first", owner="1"
        )
        assert result.duration == 60.5 and result.full_text == "Hello."
    assert [method for method, _ in calls].count("POST") == 1
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.state == "settled" and not row.capacity_held
        assert row.observed_quantities == {"audio_seconds": str(billed_seconds)}
        assert row.settled_micro_usd == billed_seconds * 1000
        assert row.evidence == "provider_reported"
        product = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.unit == "milliseconds")
            )
        )
        assert [(bucket.used, bucket.reserved) for bucket in product] == [
            (60500, 0),
            (60500, 0),
        ]
        pause = await db.get(UsagePause, "media")
        assert (pause is not None) == (mode == "money_overrun")


async def test_unknown_publisher_duration_never_reserves_or_submits(
    publisher_runtime, monkeypatch, caplog
):
    from app.services.content.podcast.podcast_duration_probe import (
        PodcastDurationUnavailable,
    )

    runtime, sessions = publisher_runtime
    submit = AsyncMock()
    monkeypatch.setattr(fun_asr_file, "submit_and_read", submit)
    probe = AsyncMock(side_effect=PodcastDurationUnavailable("range_not_supported"))
    monkeypatch.setattr(publisher_transcription, "publisher_audio_milliseconds", probe)
    with caplog.at_level("INFO"), pytest.raises(ApplicationError) as rejected:
        await publisher_transcription.transcribe_publisher_episode(
            episode_id=8,
            route=resolve_asr_route(runtime.settings, "podcast_transcription"),
            url="https://media.example/episode.mp3",
            rss_duration_seconds=None,
            owner="1",
            job_id="job",
        )
    assert rejected.value.safe_message == "Transcription did not start."
    assert not rejected.value.retryable
    assert "episode_id=8 reason=range_not_supported" in caplog.text
    submit.assert_not_awaited()
    async with sessions() as db:
        assert (
            await db.scalar(sa.select(sa.func.count()).select_from(UsageAttempt))
        ) == 0


async def test_ocr_dimensions_and_pages_funded_before_actual_submission(
    ledger, monkeypatch
):
    from PIL import Image
    from app.services.content.ocr.paddle_vl_official_api import (
        PaddleOcrVlOfficialApiProvider,
    )

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "ocr",
        "paddle_official",
        "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs",
        "PaddleOCR-VL-1.6",
        "ocr_page_v1",
        ["pages"],
        protocol="ocr_page",
        unit="pages",
        max_input_units=100,
    )
    output = io.BytesIO()
    Image.new("RGB", (10, 10)).save(output, format="PNG")
    provider = PaddleOcrVlOfficialApiProvider(api_token="synthetic")

    async def scan(*args, usage_submission=None, **kwargs):
        await usage_submission.provider_reference("ocr-task")
        return SimpleNamespace(regions=[])

    provider.scan_image = AsyncMock(side_effect=scan)
    async with owned_usage_scope("1", "ocr", "input", runtime=runtime):
        await media.scan_with_usage(provider, output.getvalue(), "image/png")
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {"pages": 1}
        assert row.settled_micro_usd == 1000 and row.provider_request_id == "ocr-task"
    assert provider.scan_image.await_count == 1
    runtime.service.enabled_features = frozenset()
    async with owned_usage_scope("1", "ocr-disabled", "input", runtime=runtime):
        with pytest.raises(ApplicationError):
            await media.scan_with_usage(provider, output.getvalue(), "image/png")
    assert provider.scan_image.await_count == 1


async def test_live_conversation_repeated_snapshots_once_per_response(
    ledger, monkeypatch
):
    from app.services.voice.realtime_conversation.models import (
        ConversationUsage,
        ConversationResponseTerminal,
        GeminiConversationSettings,
    )

    names = [
        "text_input_tokens",
        "audio_input_tokens",
        "text_output_tokens",
        "audio_output_tokens",
    ]
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "realtime_conversation",
        "gemini",
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        "test-live",
        "gemini_live_bounded_v1",
        names,
        protocol="live_session",
        max_output_units=10,
    )
    quantities = dict(zip(names, [2, 3, 0, 5]))

    async def events():
        for _ in range(2):
            yield ConversationUsage(quantities)
            yield ConversationUsage(quantities)
            yield ConversationResponseTerminal("completed")

    source = SimpleNamespace(send_audio=AsyncMock(), close=AsyncMock(), events=events)
    adapter = SimpleNamespace(provider_id="gemini", open=AsyncMock(return_value=source))
    async with owned_usage_scope("1", "live", "input", runtime=runtime):
        session = await live.open_metered_session(
            "realtime_conversation",
            adapter,
            GeminiConversationSettings("test-live", "voice", "system"),
            None,
        )
        await session.send_audio(b"\0" * 32000)
        assert len([event async for event in session.events()]) == 2
        await session.close()
    assert adapter.open.call_args.args[0].max_output_tokens == 10
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {
            key: value * 2 for key, value in quantities.items()
        }
        assert row.settled_micro_usd == 20000 and not row.capacity_held


async def test_legacy_hosted_routes_close_before_route_or_provider(monkeypatch):
    from app.services.usage import runtime as runtime_module

    runtime = SimpleNamespace(hosted=True)
    monkeypatch.setattr(runtime_module, "get_usage_runtime", lambda: runtime)
    endpoint = AsyncMock()
    middleware = runtime_module.UsageContextMiddleware(endpoint)
    sent = []

    async def send(message):
        sent.append(message)

    await middleware(
        {"type": "websocket", "path": "/api/voice-lab/deepgram/voice-agent"},
        AsyncMock(),
        send,
    )
    assert sent[0]["type"] == "websocket.close" and sent[0]["code"] == 1008
    sent.clear()
    await middleware({"type": "http", "path": "/api/voice-lab/stt"}, AsyncMock(), send)
    assert sent[0]["status"] == 503
    assert b"usage.temporarily_unavailable" in sent[1]["body"]
    endpoint.assert_not_awaited()


async def test_recovery_polls_saved_job_without_another_submission(ledger, monkeypatch):
    from datetime import timedelta
    from app.services.usage.recovery import reconcile_once
    from app.services.usage.submission import admitted_attempt
    from tests.helpers.usage import TEST_NOW

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "audio_transcription",
        "worker",
        "http://127.0.0.1:9191/api/transcribe",
        "transcription-worker-v1",
        "verified_audio_duration_v1",
        ["audio_seconds"],
        protocol="file_transcription",
    )
    async with owned_usage_scope("1", "lost-task", "input", runtime=runtime):
        async with admitted_attempt(
            "audio_transcription",
            provider="worker",
            endpoint="http://127.0.0.1:9191/api/transcribe",
            protocol="file_transcription",
            model="transcription-worker-v1",
            quantities={"audio_seconds": "1.25"},
            product_units=1250,
            runtime=runtime,
        ) as attempt:
            await attempt.provider_reference("saved-task")
    requests = []

    async def upstream(request):
        requests.append(request)
        return httpx.Response(200, json={"status": "completed"})

    runtime.service.clock = lambda: TEST_NOW + timedelta(minutes=5)
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        assert await reconcile_once(runtime, client=client) == 1
        assert await reconcile_once(runtime, client=client) == 0
    assert [request.method for request in requests] == ["GET"]
    assert requests[0].headers["Authorization"] == "Bearer synthetic"
    assert requests[0].url.path == "/api/transcribe/jobs/saved-task"
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert (
            row.state == "settled"
            and row.settled_micro_usd == 1250
            and not row.capacity_held
        )
