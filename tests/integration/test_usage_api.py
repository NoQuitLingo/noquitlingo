# ruff: noqa: F811 -- reuse the real SQLite/PostgreSQL fixture
"""Authenticated usage snapshot and cancellation contracts."""

import json
from types import SimpleNamespace

import httpx
from fastapi import FastAPI

import pytest
import sqlalchemy as sa

from app.models.auth.user_orm import User
from app.models.usage.orm import UsageBucket, UsagePause
from app.services.core.observability import ApplicationError
from app.services.usage.capabilities import build_usage_snapshot
from app.services.usage.runtime import UsageRuntime
from app.services.usage.service import request_fingerprint
from tests.helpers.usage import TEST_NOW
from tests.integration.test_usage_ledger import ACTUAL, BOUND, ledger  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


def runtime_for(service):
    runtime = UsageRuntime(
        SimpleNamespace(
            USAGE_ENFORCEMENT="on",
            USAGE_PROVIDER_ACCOUNT_REF="test",
            USAGE_POLICY="free_v1",
            USAGE_MONETIZATION_ENABLED=False,
            USAGE_TEXT_AI_ENABLED=True,
            USAGE_IMAGE_GENERATION_ENABLED=False,
            USAGE_PAID_SPEECH_ENABLED=False,
            USAGE_AUDIO_TRANSCRIPTION_ENABLED=False,
            USAGE_REALTIME_CONVERSATION_ENABLED=False,
            USAGE_OCR_ENABLED=False,
            USAGE_REALTIME_CAPTIONS_ENABLED=False,
            USAGE_INTERACTIVE_SPEECH_ENABLED=False,
        )
    )
    runtime._service = service
    return runtime


async def test_snapshot_reports_units_and_hides_vendor_budget_values(ledger):
    service, sessions, _ = ledger
    operation = await service.begin(
        account_key="1",
        feature="text_ai",
        idempotency_key="snapshot",
        fingerprint=request_fingerprint("text_ai", "input"),
    )
    snapshot = await _snapshot(sessions, runtime_for(service))

    feature = next(item for item in snapshot.features if item.id == "text_ai")
    assert feature.available is True
    assert feature.allowance is not None
    assert feature.allowance.daily.used == 0
    assert feature.allowance.daily.reserved == 1
    assert feature.allowance.daily.remaining == 29
    assert snapshot.shared_budget.state == "available"
    assert snapshot.monetization_enabled is False
    assert snapshot.available_actions == ["wait"]
    payload = snapshot.model_dump(mode="json")
    assert "user_daily_usd" not in json.dumps(payload)
    assert operation.id


async def test_snapshot_marks_unverified_account_without_allowance(ledger):
    service, sessions, _ = ledger
    async with sessions() as db:
        user = await db.get(User, 1)
        user.is_verified = False
        await db.commit()

    snapshot = await _snapshot(sessions, runtime_for(service))
    feature = next(item for item in snapshot.features if item.id == "text_ai")
    assert snapshot.email_verified is False
    assert snapshot.company_funded_ai_available is False
    assert feature.available is False
    assert feature.reason == "email_verification_required"
    assert feature.allowance is None


async def test_cancel_releases_only_reserved_operation(ledger):
    service, sessions, _ = ledger
    operation = await service.begin(
        account_key="1",
        feature="text_ai",
        idempotency_key="cancel",
        fingerprint=request_fingerprint("text_ai", "input"),
    )
    assert await service.cancel_unsubmitted_operation("1", operation.id) is True
    async with sessions() as db:
        assert all(
            bucket.reserved == 0 for bucket in await db.scalars(sa.select(UsageBucket))
        )


async def _snapshot(sessions, runtime):
    async with sessions() as db:
        return await build_usage_snapshot(db, "1", runtime=runtime, now=TEST_NOW)


async def test_exhaustion_keeps_counters_and_global_reset_is_not_promised(ledger):
    service, sessions, _ = ledger
    operation = await service.begin(
        account_key="1",
        feature="text_ai",
        idempotency_key="budget",
        fingerprint=request_fingerprint("text_ai", "input"),
    )
    async with sessions() as db:
        action = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "text_ai:monthly")
        )
        action.used = 500
        await db.commit()
    snapshot = await _snapshot(sessions, runtime_for(service))
    feature = snapshot.features[0]
    assert not feature.available and feature.reason == "quota_exhausted"
    assert feature.allowance.monthly.remaining == 0
    assert feature.allowance.daily.remaining == 29
    attempt = await service.reserve(
        operation.id, attempt_key="1", profile_id="test_text", quantities=BOUND
    )
    async with sessions() as db:
        bucket = await db.scalar(
            sa.select(UsageBucket).where(
                UsageBucket.subject_id == "global", UsageBucket.meter == "money:monthly"
            )
        )
        bucket.used = 1200
        await db.commit()
    snapshot = await _snapshot(sessions, runtime_for(service))
    assert snapshot.shared_budget.state == "exhausted"
    assert snapshot.shared_budget.next_reset_at is None
    assert attempt.id


async def test_pause_and_account_binding_change_effective_version(ledger):
    service, sessions, _ = ledger
    runtime = runtime_for(service)
    initial = await _snapshot(sessions, runtime)
    async with sessions() as db:
        db.add(
            UsagePause(profile_id="test_text", reason="overrun", created_at=TEST_NOW)
        )
        await db.commit()
    paused = await _snapshot(sessions, runtime)
    assert paused.features[0].enabled and not paused.features[0].available
    assert paused.features[0].reason == "temporarily_unavailable"
    assert paused.configuration_version != initial.configuration_version
    runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "other"
    rebound = await _snapshot(sessions, runtime)
    assert not rebound.features[0].enabled
    assert rebound.configuration_version != paused.configuration_version


async def test_self_hosted_snapshot_does_not_query_hosted_tables(ledger):
    service, sessions, _ = ledger
    runtime = runtime_for(service)
    runtime.settings.USAGE_ENFORCEMENT = "off"
    # A local profile is not a hosted user; no SQL dependency is needed.
    snapshot = await build_usage_snapshot(
        None, "local:test", runtime=runtime, now=TEST_NOW
    )
    assert snapshot.enforcement == "self_hosted"
    assert snapshot.shared_budget.state == "not_applicable"


async def test_cancel_preserves_settled_work_and_refuses_unknown_work(ledger):
    service, sessions, _ = ledger
    operation = await service.begin(
        account_key="1", feature="text_ai", idempotency_key="mixed", fingerprint="f"
    )
    first = await service.reserve(
        operation.id, attempt_key="1", profile_id="test_text", quantities=BOUND
    )
    await service.start(first.id)
    await service.settle(first.id, quantities=ACTUAL, evidence="provider_reported")
    second = await service.reserve(
        operation.id,
        attempt_key="2",
        profile_id="test_text",
        quantities={**BOUND, "output_tokens": 1},
    )
    with pytest.raises(ApplicationError):
        await service.cancel_unsubmitted_operation("2", operation.id)
    assert await service.cancel_unsubmitted_operation("1", operation.id)
    assert await service.cancel_unsubmitted_operation("1", operation.id)
    async with sessions() as db:
        from app.models.usage.orm import UsageAttempt

        assert (await db.get(UsageAttempt, first.id)).state == "settled"
        assert (await db.get(UsageAttempt, second.id)).state == "cancelled"
        assert (
            await db.scalar(
                sa.select(sa.func.sum(UsageBucket.used)).where(
                    UsageBucket.meter == "money:daily"
                )
            )
            > 0
        )
    other = await service.begin(
        account_key="1", feature="text_ai", idempotency_key="unknown", fingerprint="f"
    )
    attempt = await service.reserve(
        other.id,
        attempt_key="1",
        profile_id="test_text",
        quantities={**BOUND, "output_tokens": 1},
    )
    await service.start(attempt.id)
    await service.uncertain(attempt.id)
    with pytest.raises(ApplicationError) as denied:
        await service.cancel_unsubmitted_operation("1", other.id)
    assert denied.value.code == "usage.operation_conflict"


async def test_routes_require_real_auth_keep_account_scope_and_no_store(
    ledger, monkeypatch
):
    from app.api.routers.core import usage as routes
    from app.app_factory import register_exception_handlers
    from app.core.db import get_async_session_factory, get_db
    from app.services.core.auth import create_access_token

    service, sessions, _ = ledger
    runtime = runtime_for(service)
    monkeypatch.setattr(routes, "get_usage_runtime", lambda: runtime)
    monkeypatch.setattr(
        "app.services.usage.capabilities.get_usage_runtime", lambda: runtime
    )
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(routes.router)

    async def database():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = database
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    operation = await service.begin(
        account_key="1", feature="text_ai", idempotency_key="route", fingerprint="f"
    )
    headers = {
        "Authorization": "Bearer "
        + create_access_token({"sub": "1", "token_version": 0})[0]
    }
    other_headers = {
        "Authorization": "Bearer "
        + create_access_token({"sub": "2", "token_version": 0})[0]
    }
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get("/api/usage")).status_code == 401
        response = await client.get("/api/usage", headers=headers)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "private, no-store"
        path = f"/api/usage/operations/{operation.id}"
        assert (await client.get(path, headers=other_headers)).status_code == 404
        assert (
            await client.post(path + "/cancel", headers=other_headers)
        ).status_code == 404
        result = await client.post(path + "/cancel", headers=headers)
        assert result.status_code == 200
        assert result.json()["operation"]["state"] == "cancelled"
        assert result.json()["cancelled"] is True
