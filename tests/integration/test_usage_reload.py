# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Real ledger, independent workers sharing an operator-controlled directory."""

import json
from types import SimpleNamespace

from pydantic import SecretStr
import pytest

from app.services.core.observability import ApplicationError
from app.services.usage.configuration import ConfigurationError, load_configuration
from app.services.usage.runtime import FEATURE_SETTINGS, UsageRuntime
from tests.helpers.usage import usage_config
from tests.integration.test_usage_ledger import ACTUAL, begin, ledger, reserve  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


def stage(
    root,
    name,
    *,
    daily=7,
    rate="0.30",
    account="test",
    expired=False,
    routes=None,
    estimated=False,
    capacity=None,
):
    config = usage_config(version=name, budget="0.05", rate=rate, estimated=estimated)
    policy = config.policy.model_dump(mode="json")
    policy["features"]["text_ai"]["daily"] = daily
    policy["text_routes"] = routes
    policy["capacity"] = dict(
        user_operations=4,
        global_operations=9,
        user_attempts=4,
        global_attempts=9,
        user_voice=1,
        user_queued=1,
        **(capacity or {}),
    )
    catalog = config.catalog.model_dump(mode="json")
    profile = catalog["profiles"][0]
    profile["binding"]["account_ref"] = account
    profile["effective_from"] = "2000-01-01T00:00:00Z"
    if expired:
        profile["effective_until"] = "2001-01-01T00:00:00Z"
    staging = root / "staging"
    staging.mkdir()
    for filename, data in (
        ("usage-free-v1.json", policy),
        ("provider-prices.json", catalog),
        ("usage-fx.json", config.fx.model_dump(mode="json")),
    ):
        (staging / filename).write_text(json.dumps(data), encoding="utf-8")
    revision = load_configuration(staging).content_hash
    (root / "versions").mkdir(exist_ok=True)
    staging.rename(root / "versions" / revision)
    return revision


def switch(root, revision):
    temporary = root / "new-marker"
    temporary.write_text(revision + "\n", encoding="ascii")
    temporary.replace(root / "active")


def worker(root, sessions):
    flags = dict.fromkeys(FEATURE_SETTINGS.values(), False)
    flags["USAGE_TEXT_AI_ENABLED"] = True
    return UsageRuntime(
        SimpleNamespace(
            USAGE_ENFORCEMENT="on",
            USAGE_PROVIDER_ACCOUNT_REF="test",
            USAGE_BUNDLE_ROOT=root,
            USAGE_PAID_PROVIDER_CALLS_ENABLED=True,
            **flags,
        ),
        sessions=sessions,
    )


async def test_atomic_activation_stale_workers_and_receipt_survive_rollback(
    ledger, tmp_path
):
    _, sessions, _ = ledger
    previous = stage(tmp_path, "before", estimated=True)
    updated = stage(tmp_path, "after", daily=1, rate="0.75")
    switch(tmp_path, previous)
    running = worker(tmp_path, sessions)
    stale = worker(tmp_path, sessions)
    old_service = running.service
    operation = await begin(old_service)
    attempt = await reserve(old_service, operation)
    await old_service.start(attempt.id)
    pending = await begin(stale.service, "pending", owner="2")
    hold = await reserve(stale.service, pending)

    prepared = await running.reload_usage("usage-prepare", updated)
    assert prepared == {"active_revision": previous, "prepared_revision": updated}
    with pytest.raises(ConfigurationError):
        await running.reload_usage("usage-activate", updated)
    assert running.service is old_service
    switch(tmp_path, updated)
    with pytest.raises(ApplicationError) as blocked:
        await stale.service.start(hold.id)
    assert blocked.value.code == "usage.temporarily_unavailable"
    await stale.service.cancel_unsubmitted(hold.id)
    await stale.service.finish(pending.id)
    with pytest.raises(ApplicationError):
        await begin(stale.service, "wrong-version")
    await running.reload_usage("usage-activate", updated)
    assert running.service.capacity.global_operations == 9
    assert worker(tmp_path, sessions).service.configuration.content_hash == updated

    # Receipt uses the original tariff, while the new lower allowance sees
    # the already-spent action. Neither cutover nor rollback resets counters.
    assert await running.service.settle(attempt.id, quantities=ACTUAL) == 425
    await running.service.finish(operation.id)
    with pytest.raises(ApplicationError) as denied:
        await begin(running.service, "next")
    assert denied.value.code == "usage.quota_exhausted"
    switch(tmp_path, previous)
    await running.reload_usage("usage-activate", previous)
    resumed = await begin(running.service, "next")
    assert resumed.created
    await running.service.finish(resumed.id)


async def test_reading_limits_follow_activation_and_rollback(tmp_path, monkeypatch):
    from app.services.learning.collocation_detection_service import (
        CollocationAdmission,
        CollocationOverloadedError,
    )
    from app.services.usage.runtime import owned_usage_scope

    previous = stage(tmp_path, "before")
    updated = stage(
        tmp_path,
        "after",
        capacity=dict(
            user_collocation_waiting_sentences=2, user_collocation_prefetch_batches=3
        ),
    )
    switch(tmp_path, previous)
    runtime = worker(tmp_path, object())
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    admission = CollocationAdmission(
        max_concurrent=1,
        max_queued=1,
        queue_wait_timeout_seconds=1,
        retry_after_seconds=1,
    )
    active = admission.reserve(allow_queue=True)
    await runtime.reload_usage("usage-prepare", updated)
    async with owned_usage_scope("a", "before", []):
        first = admission.reserve(allow_queue=True)
    async with owned_usage_scope("b", "before", []):
        with pytest.raises(CollocationOverloadedError):
            admission.reserve(allow_queue=True)

    switch(tmp_path, updated)
    await runtime.reload_usage("usage-activate", updated)
    assert runtime.service.capacity.user_collocation_prefetch_batches == 3
    async with owned_usage_scope("a", "after", []):
        second = admission.reserve(allow_queue=True)
        with pytest.raises(CollocationOverloadedError, match="queue_full"):
            admission.reserve(allow_queue=True)
        await second.release()
        replacement = admission.reserve(allow_queue=True)
    async with owned_usage_scope("b", "after", []):
        other = admission.reserve(allow_queue=True)
    assert admission.active_count == 1
    assert admission.queued_count == 3

    switch(tmp_path, previous)
    await runtime.reload_usage("usage-activate", previous)
    assert runtime.service.capacity.user_collocation_prefetch_batches is None
    async with owned_usage_scope("c", "rollback", []):
        with pytest.raises(CollocationOverloadedError):
            admission.reserve(allow_queue=True)
    for reservation in (active, first, replacement, other):
        assert reservation.active
        await reservation.release()
    assert admission.queued_count == admission.active_count == 0


async def test_switch_during_start_fences_both_old_worker_and_old_hold(
    ledger, tmp_path, monkeypatch
):
    _, sessions, _ = ledger
    previous = stage(tmp_path, "before")
    updated = stage(tmp_path, "after")
    switch(tmp_path, previous)
    running = worker(tmp_path, sessions)
    service = running.service
    operation = await begin(service)
    hold = await reserve(service, operation)
    await running.reload_usage("usage-prepare", updated)
    eligible = service._eligible

    async def switch_in_transaction(*args):
        await eligible(*args)
        switch(tmp_path, updated)

    monkeypatch.setattr(service, "_eligible", switch_in_transaction)
    with pytest.raises(ApplicationError) as stale:
        await service.start(hold.id)
    assert stale.value.code == "usage.temporarily_unavailable"
    await running.reload_usage("usage-activate", updated)
    with pytest.raises(ApplicationError) as denied:
        await running.service.start(hold.id)
    assert denied.value.code == "usage.temporarily_unavailable"
    # The denied claim cancelled the old hold, not an uncertain submission.
    await running.service.finish(operation.id)
    replacement = await begin(running.service, "replacement")
    assert replacement.created
    await running.service.finish(replacement.id)


async def test_preparation_qualifies_selected_text_destinations(tmp_path):
    baseline = stage(tmp_path, "baseline")
    switch(tmp_path, baseline)
    runtime = worker(tmp_path, object())
    selected = stage(tmp_path, "one", routes=["primary"], estimated=True)
    with pytest.raises(ConfigurationError):
        await runtime.reload_usage("usage-prepare", selected)
    binding = runtime.service.configuration.profile("test_text").binding
    for role in ("PRIMARY", "FALLBACK"):
        prefix = f"LLM_{role}_"
        setattr(runtime.settings, prefix + "PROVIDER", binding.provider)
        setattr(runtime.settings, prefix + "BASE_URL", binding.endpoint)
        setattr(runtime.settings, prefix + "MODEL", binding.requested_model)
        setattr(runtime.settings, prefix + "API_KEY", SecretStr("fixture"))
    await runtime.reload_usage("usage-prepare", selected)
    duplicate = stage(tmp_path, "two", routes=["primary", "fallback"])
    with pytest.raises(ConfigurationError):
        await runtime.reload_usage("usage-prepare", duplicate)
    assert await runtime.reload_usage("usage-status", None) == {
        "active_revision": baseline,
        "prepared_revision": selected,
    }


async def test_invalid_candidates_and_missing_marker_fail_closed_without_spoiling_active(
    tmp_path,
):
    before = stage(tmp_path, "baseline")
    switch(tmp_path, before)
    runtime = worker(tmp_path, object())
    broken = stage(tmp_path, "modified")
    path = tmp_path / "versions" / broken / "usage-free-v1.json"
    path.write_text(path.read_text().replace("modified", "untrusted"))
    for revision in (
        broken,
        "../other",
        stage(tmp_path, "other", account="wrong"),
        stage(tmp_path, "expired", expired=True, estimated=True),
    ):
        with pytest.raises(ConfigurationError):
            await runtime.reload_usage("usage-prepare", revision)
    assert await runtime.reload_usage("usage-status", None) == {
        "active_revision": before,
        "prepared_revision": None,
    }
    (tmp_path / "active").unlink()
    unavailable = worker(tmp_path, object())
    with pytest.raises(ApplicationError):
        _ = unavailable.service
    await unavailable.reload_usage("usage-prepare", before)
    switch(tmp_path, before)
    await unavailable.reload_usage("usage-activate", before)
    assert unavailable.service.configuration.content_hash == before


async def test_reload_requires_explicit_opt_in():
    for mode in ("self_hosted", "on"):
        runtime = UsageRuntime(SimpleNamespace(USAGE_ENFORCEMENT=mode))
        with pytest.raises(ConfigurationError):
            await runtime.reload_usage("usage-status", None)
