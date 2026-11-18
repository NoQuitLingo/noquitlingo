# ruff: noqa: F811 -- reuse the real SQLite/PostgreSQL fixture
"""Authenticated operation ownership and cancellation contracts."""

from types import SimpleNamespace

import httpx
from fastapi import FastAPI

import pytest
import sqlalchemy as sa

from app.models.usage.orm import UsageBucket
from app.services.core.observability import ApplicationError
from app.services.usage.runtime import UsageRuntime
from app.services.usage.service import request_fingerprint
from tests.integration.test_usage_ledger import ACTUAL, BOUND, ledger  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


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
    runtime = UsageRuntime(SimpleNamespace(USAGE_ENFORCEMENT="on"))
    runtime._service = service
    monkeypatch.setattr(routes, "get_usage_runtime", lambda: runtime)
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
        assert "/api/usage" not in app.openapi()["paths"]
        assert (await client.get("/api/usage", headers=headers)).status_code == 404
        path = f"/api/usage/operations/{operation.id}"
        assert (await client.get(path)).status_code == 401
        response = await client.get(path, headers=headers)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "private, no-store"
        assert response.json()["id"] == operation.id
        assert (await client.get(path, headers=other_headers)).status_code == 404
        assert (
            await client.post(path + "/cancel", headers=other_headers)
        ).status_code == 404
        result = await client.post(path + "/cancel", headers=headers)
        assert result.status_code == 200
        assert result.json()["operation"]["state"] == "cancelled"
        assert result.json()["cancelled"] is True
