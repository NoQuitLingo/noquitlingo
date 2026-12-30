"""Admission and receipt boundaries on the portable ledger, with synthetic rates."""

import asyncio
import json
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
import sqlalchemy as sa

from app.models.usage.orm import (
    UsageAttempt,
    UsageBucket,
    UsageOperation,
    UsagePause,
    UsageSubject,
)
from app.models.usage.pricing import MAX_I64, BudgetLimits
from app.services.asr import resolve_asr_route
from app.services.core.observability import ApplicationError
from app.services.transcription import fun_asr_file
from app.services.usage import publisher_transcription
from app.services.usage.configuration import ConfigurationError, load_configuration
from app.services.usage.service import UsageService, request_fingerprint, usage_error
from tests.helpers.usage import TEST_NOW, fixed_estimate, usage_config
from tests.integration.test_usage_ledger import ledger  # noqa: F401
from tests.integration.test_usage_media_boundaries import publisher_runtime  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]
PUBLISHER = "publisher_transcription"
AUDIO = "audio_transcription"


def _tariff(config, rate, *, user="1", shared="1"):
    profile = config.catalog.profiles[0]
    meter = profile.meters[0].model_copy(update={"rate": rate, "per_units": 1_000_000})
    profile = profile.model_copy(update={"meters": (meter,)})
    budgets = BudgetLimits(
        user_daily_usd=user,
        user_monthly_usd=user,
        global_daily_usd=shared,
        global_monthly_usd=shared,
    )
    return replace(
        config,
        catalog=config.catalog.model_copy(update={"profiles": (profile,)}),
        policy=config.policy.model_copy(update={"budgets": budgets}),
    )


@pytest.fixture
def publisher(publisher_runtime):  # noqa: F811
    runtime, _ = publisher_runtime
    service = runtime.service
    config = _tariff(service.configuration, "7")
    audio = config.policy.features[AUDIO]
    limits = audio.model_copy(
        update={
            "daily": None,
            "monthly": None,
            "weekly": 7003,
            "weekly_grace": 1101,
            "reserve_user_estimate": True,
        }
    )
    features = {AUDIO: audio, PUBLISHER: limits}
    service.configuration = replace(
        config, policy=config.policy.model_copy(update={"features": features})
    )
    service.enabled_features = frozenset(features)
    return runtime


async def _begin(service, key, *, owner="1", feature=PUBLISHER, queued=False):
    return await service.begin(
        account_key=owner,
        feature=feature,
        idempotency_key=str(key),
        fingerprint=request_fingerprint("job", {"publisher_episode": key}),
        queued=queued,
    )


async def _reserve(service, operation, ms):
    return await service.reserve(
        operation.id,
        attempt_key="task",
        profile_id="media",
        quantities={"audio_seconds": "17"},
        product_units=ms,
    )


async def _assert_money(service, *, user, shared, used=0):
    async with service.sessions() as db:
        money = await db.scalars(
            sa.select(UsageBucket).where(UsageBucket.unit == "micro_usd")
        )
        balances = {
            (b.subject_id == "global", b.meter): (b.used, b.reserved) for b in money
        }
        assert balances == {
            (global_scope, meter): (used, shared if global_scope else user)
            for global_scope in (True, False)
            for meter in ("money:daily", "money:monthly")
        }


@pytest.mark.parametrize(
    "limit,competitor", [("max_active_per_user", "1"), ("max_active_global", "2")]
)
async def test_feature_slot_race_and_dispatch_count_uncertain_work(
    publisher, limit, competitor
):
    service = publisher.service
    features = service.configuration.policy.features
    features[PUBLISHER] = features[PUBLISHER].model_copy(update={limit: 1})
    queued = await _begin(service, "queued", queued=True)
    outcomes = await asyncio.gather(
        _begin(service, "first"),
        _begin(service, "second", owner=competitor),
        return_exceptions=True,
    )
    (operation,) = [r for r in outcomes if not isinstance(r, Exception)]
    (denial,) = [r for r in outcomes if isinstance(r, ApplicationError)]
    assert denial.code == "usage.concurrency_limited"
    if limit == "max_active_per_user":
        # A queued attempt may already be funded, but must not retain that
        # funding after a denied dispatch. It does not own an active slot.
        await _reserve(service, queued, 1500)
        other = await _begin(service, "other", owner="2")
        await service.finish(other.id)
    attempt = await _reserve(service, operation, 1001)
    await service.start(attempt.id)
    await service.uncertain(attempt.id)
    with pytest.raises(ApplicationError) as rejected:
        await service.dispatch(queued.id)
    assert rejected.value.code == "usage.concurrency_limited"
    async with service.sessions() as db:
        global_subject = await db.get(UsageSubject, "global")
        assert (global_subject.active_operations, global_subject.active_attempts) == (
            1,
            1,
        )
        assert (await db.get(UsageOperation, queued.id)).capacity_state == "queued"
    await _assert_money(service, user=14, shared=119)
    await service.settle(
        attempt.id, quantities={"audio_seconds": "2"}, product_units=1001
    )
    await service.finish(operation.id)
    await service.dispatch(queued.id)
    await service.finish(queued.id)


async def test_weekly_grace_requires_remaining_base_and_settles_original_week(
    publisher,
):
    service = publisher.service
    monday = datetime(2026, 11, 2, tzinfo=timezone.utc)
    # Already Monday locally, still Sunday for admission.
    service.clock = lambda: (monday - timedelta(seconds=1)).astimezone(
        timezone(timedelta(hours=3))
    )
    first = await _begin(service, "full")
    held = await _reserve(service, first, 7003)
    second = await _begin(service, "second")
    with pytest.raises(ApplicationError) as exhausted:
        await _reserve(service, second, 1)
    assert exhausted.value.code == "usage.quota_exhausted"
    assert exhausted.value.safe_params == {
        "feature": AUDIO,
        "reset_at": monday.isoformat(),
    }
    await service.cancel_unsubmitted(held.id)
    await service.finish(first.id)

    regular = await _reserve(service, second, 4003)
    await service.start(regular.id)
    await service.settle(
        regular.id, quantities={"audio_seconds": "4"}, product_units=4003
    )
    await service.finish(second.id)
    last = await _begin(service, "last")
    with pytest.raises(ApplicationError) as too_large:
        await _reserve(service, last, 4102)
    assert too_large.value.code == "usage.quota_exhausted"
    final = await _reserve(service, last, 4101)
    await service.start(final.id)
    service.clock = lambda: monday
    with pytest.raises(ApplicationError):
        await service.settle(
            final.id, quantities={"audio_seconds": "6"}, product_units=MAX_I64 + 1
        )
    await service.settle(
        final.id, quantities={"audio_seconds": "6"}, product_units=5200
    )
    await service.finish(last.id)
    current = await _begin(service, "new-week")
    await _reserve(service, current, 7003)
    async with service.sessions() as db:
        buckets = await db.scalars(
            sa.select(UsageBucket).where(UsageBucket.unit == "milliseconds")
        )
        assert {(b.meter, b.period_start, b.used, b.reserved) for b in buckets} == {
            (f"{PUBLISHER}:weekly", monday - timedelta(weeks=1), 9203, 0),
            (f"{PUBLISHER}:weekly", monday, 0, 7003),
        }
        assert await db.get(UsagePause, "media") is None


@pytest.mark.parametrize(
    "user,shared,allowed",
    [
        ("0.000033", "0.000187", True),
        ("0.000032", "0.000187", False),
        ("0.000033", "0.000186", False),
    ],
)
async def test_reprice_estimate_and_global_bound_atomically(
    publisher, user, shared, allowed
):
    service = publisher.service
    operation = await _begin(service, "priced")
    attempt = await _reserve(service, operation, 2001)
    await _assert_money(service, user=21, shared=119)
    changed = UsageService(
        service.sessions,
        _tariff(service.configuration, "11", user=user, shared=shared),
        enabled_features=[PUBLISHER],
        paid_enabled=True,
        clock=service.clock,
    )
    if allowed:
        await changed.start(attempt.id)
        await _assert_money(service, user=33, shared=187)
        # A receipt on the old worker still uses the submission price, including
        # a personal overrun without exceeding the provider bound.
        await service.settle(
            attempt.id, quantities={"audio_seconds": "4"}, product_units=3750
        )
    else:
        with pytest.raises(ApplicationError) as rejected:
            await changed.start(attempt.id)
        assert rejected.value.code == "usage.quota_exhausted"
        assert ("reset_at" in rejected.value.safe_params) == (user == "0.000032")
    await service.finish(operation.id)
    await _assert_money(service, user=0, shared=0, used=44 if allowed else 0)
    async with service.sessions() as db:
        assert await db.get(UsagePause, "media") is None
        row = await db.get(UsageAttempt, attempt.id)
        assert row.state == ("settled" if allowed else "cancelled")
        product = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.unit == "milliseconds")
        )
        assert (product.used, product.reserved) == (3750 if allowed else 0, 0)


async def test_fixed_publisher_price_keeps_the_full_platform_hold(
    publisher, tmp_path, monkeypatch
):
    service = publisher.service
    config = _tariff(service.configuration, "7", user="0.000021", shared="0.302399")
    catalog = config.catalog.model_dump(mode="json")
    catalog["profiles"][0] = fixed_estimate(catalog["profiles"][0])
    (tmp_path / "provider-prices.json").write_text(json.dumps(catalog))
    (tmp_path / "usage-fx.json").write_text(config.fx.model_dump_json())
    policy = config.policy.model_dump(mode="json")
    limits = tmp_path / "usage-free-v1.json"
    limits.write_text(json.dumps(policy))
    with pytest.raises(ConfigurationError, match="publisher_transcription"):
        load_configuration(tmp_path)  # This price cannot also fund uploads.
    del policy["features"][AUDIO]
    limits.write_text(json.dumps(policy))
    service.configuration = load_configuration(tmp_path)

    monkeypatch.setattr(
        publisher_transcription,
        "publisher_audio_milliseconds",
        AsyncMock(return_value=2001),
    )

    async def provider(*args, **kwargs):
        await _assert_money(service, user=21, shared=302400)
        return fun_asr_file.FunAsrReceipt(
            4,
            3750,
            {
                "properties": {"original_duration_in_milliseconds": 3750},
                "transcripts": [{"text": "Test."}],
            },
        )

    submit = AsyncMock(side_effect=provider)
    monkeypatch.setattr(fun_asr_file, "submit_and_read", submit)
    inputs = dict(
        episode_id=42,
        owner="1",
        route=resolve_asr_route(publisher.settings, "podcast_transcription"),
        url="https://audio.example.invalid/episode",
        rss_duration_seconds=None,
    )
    # Three estimated seconds fit the user budget. The 43,200-second platform
    # reservation is one micro-USD short, so no request may reach the provider.
    transcribe = publisher_transcription.transcribe_publisher_episode
    with pytest.raises(ApplicationError) as denied:
        await transcribe(**inputs, job_id="low")
    assert denied.value.code == "usage.quota_exhausted"
    submit.assert_not_awaited()
    policy["budgets"].update(global_daily_usd="0.3024", global_monthly_usd="0.3024")
    limits.write_text(json.dumps(policy))
    service.configuration = load_configuration(tmp_path)
    await transcribe(**inputs, job_id="funded")
    submit.assert_awaited_once()
    await _assert_money(service, user=0, shared=0, used=28)
    async with service.sessions() as db:
        weekly = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.unit == "milliseconds")
        )
        assert (weekly.used, weekly.reserved) == (3750, 0)
        assert await db.get(UsagePause, "media") is None


async def test_publisher_uses_split_counter_but_fences_legacy_jobs_and_uploads(
    publisher, monkeypatch
):
    service = publisher.service
    policy = service.configuration.policy
    legacy = UsageService(
        service.sessions,
        replace(
            service.configuration,
            policy=policy.model_copy(
                update={"features": {AUDIO: policy.features[AUDIO]}}
            ),
        ),
        enabled_features=[AUDIO],
        paid_enabled=True,
        clock=service.clock,
    )
    upload = await _begin(service, "upload", feature=AUDIO)
    with pytest.raises(ApplicationError) as rejected:
        await _reserve(service, upload, 2001)
    assert rejected.value.code == "usage.temporarily_unavailable"
    await service.finish(upload.id)
    original = await _begin(legacy, 41, feature=AUDIO)
    held = await _reserve(legacy, original, 2001)
    await legacy.start(held.id)
    await legacy.uncertain(held.id)
    monkeypatch.setattr(
        publisher_transcription,
        "publisher_audio_milliseconds",
        AsyncMock(return_value=2001),
    )
    submit = AsyncMock(
        return_value=fun_asr_file.FunAsrReceipt(
            3,
            2740,
            {
                "properties": {"original_duration_in_milliseconds": 2740},
                "transcripts": [{"text": "Test."}],
            },
        )
    )
    monkeypatch.setattr(fun_asr_file, "submit_and_read", submit)
    inputs = dict(
        episode_id=41,
        owner="2",
        route=resolve_asr_route(publisher.settings, "podcast_transcription"),
        url="https://audio.example.invalid/clip",
        rss_duration_seconds=None,
    )
    with pytest.raises(ApplicationError) as duplicate:
        await publisher_transcription.transcribe_publisher_episode(
            **inputs, job_id="pending"
        )
    assert duplicate.value.code == "usage.operation_conflict"
    submit.assert_not_awaited()
    await legacy.settle(held.id, quantities={"audio_seconds": "3"}, product_units=2001)
    await legacy.finish(original.id)
    replay = await _begin(service, 41)
    assert not replay.created and replay.id == original.id
    await publisher_transcription.transcribe_publisher_episode(**inputs, job_id="fresh")
    submit.assert_awaited_once()
    async with service.sessions() as db:
        weekly = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == f"{PUBLISHER}:weekly")
        )
        assert (weekly.used, weekly.reserved) == (2740, 0)


async def test_publisher_invoice_requires_actual_duration_without_pausing_on_estimate_overrun(
    publisher,
):
    service = publisher.service
    operation = await _begin(service, "lost")
    attempt = await _reserve(service, operation, 1001)
    await service.start(attempt.id)
    await service.uncertain(attempt.id)
    receipt = dict(
        quantities={"audio_seconds": "3"},
        evidence="invoice_adjusted",
        receipt_key="confirmed",
        reconcile=True,
    )
    with pytest.raises(ApplicationError) as missing:
        await service.settle(attempt.id, product_units=None, **receipt)
    assert missing.value.code == "usage.operation_conflict"
    await _assert_money(service, user=14, shared=119)

    await service.settle(attempt.id, product_units=2700, **receipt)
    await _assert_money(service, user=0, shared=0, used=21)
    async with service.sessions() as db:
        weekly = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == f"{PUBLISHER}:weekly")
        )
        assert (weekly.used, weekly.reserved) == (2700, 0)
        assert await db.get(UsagePause, "media") is None


async def test_stale_guard_fences_only_admission(publisher):
    service = publisher.service

    def stale():
        raise usage_error("temporarily_unavailable")

    blocked = UsageService(
        service.sessions,
        service.configuration,
        enabled_features=[PUBLISHER],
        paid_enabled=True,
        clock=service.clock,
        admission_guard=stale,
    )
    live = await _begin(service, "live")
    queued = await _begin(service, "queue", queued=True)
    attempt = await _reserve(service, live, 2500)
    for action in (
        lambda: _begin(blocked, "new"),
        lambda: blocked.dispatch(queued.id),
        lambda: _reserve(blocked, queued, 1001),
        lambda: blocked.start(attempt.id),
    ):
        with pytest.raises(ApplicationError) as rejected:
            await action()
        assert rejected.value.code == "usage.temporarily_unavailable"
    await blocked.cancel_unsubmitted_operation("1", queued.id)
    await service.start(attempt.id)
    await blocked.uncertain(attempt.id)
    await blocked.recover()
    await blocked.settle(
        attempt.id, quantities={"audio_seconds": "3"}, product_units=2700
    )
    await blocked.finish(live.id)
    await _assert_money(service, user=0, shared=0, used=21)


async def test_fixed_rate_survives_a_delayed_receipt(ledger):  # noqa: F811
    service, _, _ = ledger
    service.configuration = usage_config(rate="7")
    operation = await _begin(service, "fixed", feature="text_ai")
    quantities = {
        "uncached_input_tokens": 3,
        "cached_input_tokens": 0,
        "output_tokens": 0,
    }
    attempt = await service.reserve(
        operation.id, attempt_key="text", profile_id="test_text", quantities=quantities
    )
    assert attempt.reserved_micro_usd == 21
    await service.start(attempt.id)
    await _assert_money(service, user=21, shared=21)
    service.clock = lambda: TEST_NOW + timedelta(days=2, hours=5)
    assert await service.settle(attempt.id, quantities=quantities) == 21
    await service.finish(operation.id)
    await _assert_money(service, user=0, shared=0, used=21)
