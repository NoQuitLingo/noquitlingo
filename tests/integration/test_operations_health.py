# ruff: noqa: F811 -- shared real SQL fixture
"""Private fleet outcomes on real SQLite and optional loopback PostgreSQL."""

import asyncio
import time
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr
import pytest
import pytest_asyncio
from sqlalchemy import delete, select, text

from app.api.routers.core import auth as auth_routes
from app.api.routers.core import operations as health_routes
from app.db.operations_schema import upgrade_operations
from app.db.llm_operations_schema import (
    upgrade_llm_operations,
    downgrade_llm_operations,
)
from app.models.core.operations_orm import OperationsBucket, OperationsProducer
from app.services.core import operations_health as operations
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="function")]
BASE = 1_800_000_000


def configuration(**overrides):
    return SimpleNamespace(
        **{
            # Exercise portable SQL against both fixture dialects; activation
            # itself is PostgreSQL-only (covered separately by config tests).
            "DATABASE_URL": "postgresql+asyncpg://test-only.invalid/operations",
            "OPERATIONS_READ_KEY": SecretStr("test-only-read-key-" + "x" * 32),
            "OPERATIONS_EXPECTED_PRODUCERS": 1,
            "OPERATIONS_ENVIRONMENT": "staging",
            "OPERATIONS_SYNTHETIC_USER_ID": 99,
            "OPERATIONS_SYNTHETIC_EMAIL": SecretStr("synthetic@example.com"),
            "NOQUITLINGO_LOCAL_DATABASE_PATH": "",
            "NOQUITLINGO_LOCAL_PROFILE_ID": "",
            "NOQUITLINGO_EMBEDDED_BACKEND": False,
            "RELEASE_VERSION": "test-release",
            **overrides,
        }
    )


@pytest_asyncio.fixture(loop_scope="function")
async def fleet(library_database, monkeypatch):
    engine, sessions = library_database
    async with engine.begin() as connection:
        await connection.run_sync(upgrade_operations)
        await connection.run_sync(upgrade_llm_operations)
    if engine.dialect.name == "sqlite":
        # These are portable SQL semantics tests, not SQLite startup benchmarks.
        # Its synchronous connect hooks can exceed the hosted exporter budget;
        # initialize both concurrent writers without changing any runtime limit.
        async with engine.connect() as first, engine.connect() as second:
            # Warm ORM metadata as well as native connection hooks. Lazy
            # global mapper setup is not part of this steady-state SQL test
            # and can otherwise consume the first heartbeat's caller budget.
            await first.execute(select(OperationsProducer).limit(1))
            # SQLite begins IMMEDIATE even for SELECT: release its writer lock
            # before checking the other still-checked-out connection.
            await first.rollback()
            await second.execute(text("SELECT 1"))
    now = [BASE]
    config = configuration()
    collector = operations.OperationsCounters(sessions, config, clock=lambda: now[0])
    monkeypatch.setattr(operations, "_current", collector)
    monkeypatch.setattr(health_routes, "settings", config)
    yield engine, sessions, now, config, collector


async def publish_heartbeats(*collectors):
    # These are healthy ticks at one simulated instant. SQLite BEGIN IMMEDIATE
    # would charge the second producer's deadline for the first writer's lock.
    for collector in collectors:
        assert await collector.heartbeat()


async def advance(now, seconds, *collectors):
    for _ in range(seconds // 20):
        now[0] += 20
        await publish_heartbeats(*collectors)


async def test_shared_counts_are_atomic_and_exclude_expected_and_synthetic_traffic(
    fleet,
):
    engine, sessions, now, config, a = fleet
    config.OPERATIONS_EXPECTED_PRODUCERS = 2
    b = operations.OperationsCounters(sessions, config, clock=lambda: now[0])
    await asyncio.gather(a.heartbeat(), b.heartbeat())
    assert (await a.snapshot()).coverage == "warming_up"
    await asyncio.gather(a.record("login", "success"), b.record("login", "success"))
    await a.record("login", "unexpected")
    await a.record("login", "expected")
    await a.record("login", "success", synthetic=True)
    async with a.observe("verification_send"):
        assert engine.pool.checkedout() == 0
        async with sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
    await advance(now, 360, a, b)
    result = await b.snapshot()
    assert result.complete, result.model_dump()
    assert result.window_start == BASE * 1000
    assert result.window_end == (BASE + 300) * 1000
    assert result.login.model_dump() == {"attempts": 3, "unexpected_failures": 1}
    assert result.verification.send_attempts == 1
    assert result.verification.delivery_observed is False
    assert result.verification.queue_present is False
    assert "synthetic@example.com" not in result.model_dump_json()
    async with sessions() as db:
        rows = (
            await db.execute(
                select(
                    OperationsBucket.operation,
                    OperationsBucket.outcome,
                    OperationsBucket.count,
                )
            )
        ).all()
    assert sorted(rows) == [
        ("login", "expected", 1),
        ("login", "success", 2),
        ("login", "unexpected", 1),
        ("verification_send", "success", 1),
    ]


async def test_llm_final_outcomes_attempts_histograms_and_old_producer_coverage(fleet):
    from app.services.core.llm_routing import ChatEndpoint, LLMRouter
    from app.services.core.observability import ApplicationError

    _, sessions, now, _, collector = fleet
    await collector.heartbeat()
    router = LLMRouter(attempt_timeout=1, total_timeout=2)
    endpoints = [
        ChatEndpoint("primary", "fake", "https://first.invalid/v1", "model-a", None),
        ChatEndpoint("fallback", "fake", "https://second.invalid/v1", "model-b", None),
    ]
    good = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(content="PRIVATE-CONTENT", tool_calls=None),
                finish_reason="stop",
            )
        ]
    )

    async def recovered(endpoint):
        if endpoint.role == "primary":
            raise TimeoutError("PRIVATE-ERROR")
        return good

    await router.complete(endpoints, recovered, stream=False)

    async def down(_endpoint):
        raise TimeoutError()

    with pytest.raises(TimeoutError):
        await router.complete(endpoints, down, stream=False)

    async def denied(_endpoint):
        raise ApplicationError(
            code="usage.quota_exhausted", status_code=429, safe_message="Quota"
        )

    with pytest.raises(ApplicationError):
        await router.complete(endpoints, denied, stream=False)

    async def cancelled(_endpoint):
        raise asyncio.CancelledError()

    with pytest.raises(asyncio.CancelledError):
        await router.complete(endpoints, cancelled, stream=False)

    class Stream:
        async def __aiter__(self):
            yield SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        delta=SimpleNamespace(content="PRIVATE-CONTENT"),
                        finish_reason=None,
                    )
                ]
            )
            yield SimpleNamespace(
                choices=[SimpleNamespace(delta=None, finish_reason="stop")]
            )

        async def close(self):
            pass

    async def streaming(_endpoint):
        return Stream()

    stream = await router.complete(endpoints, streaming, stream=True)
    assert len([chunk async for chunk in stream]) == 2
    marker = operations._synthetic_request.set(True)
    try:

        async def synthetic(_endpoint):
            return good

        await router.complete(endpoints, synthetic, stream=False)
    finally:
        operations._synthetic_request.reset(marker)
    await advance(now, 360, collector)
    snapshot = await collector.snapshot()
    metrics = snapshot.llm
    assert metrics.complete
    assert (metrics.requests, metrics.successes, metrics.failures) == (3, 2, 1)
    assert (metrics.blocked, metrics.cancelled) == (1, 1)
    assert (metrics.fallback_requests, metrics.fallback_successes) == (2, 1)
    assert (metrics.primary.attempts, metrics.primary.failures) == (3, 2)
    assert (metrics.fallback.attempts, metrics.fallback.failures) == (2, 1)
    assert sum(metrics.latency_buckets) == 2
    assert sum(metrics.first_token_buckets) == 1
    assert snapshot.release_evidence.complete
    assert "PRIVATE-" not in snapshot.model_dump_json()
    async with sessions() as db:
        await db.execute(text("UPDATE operations_producers SET llm_version=0"))
        await db.commit()
    mixed = await collector.snapshot()
    assert mixed.complete and not mixed.llm.complete


async def test_llm_synthetic_identity_is_request_scoped_outside_auth_routes(fleet):
    _, _, now, _, collector = fleet
    await collector.heartbeat()
    app = FastAPI()
    app.add_middleware(operations.OperationsAuthMiddleware)

    @app.post("/test-generation/{user_id}")
    async def generate(user_id: int):
        operations.bind_verified_identity(user_id)
        await operations.record_llm(
            {("llm_primary", "success"): 1},
            outcome="success",
            fallback_used=False,
            duration_ms=1000,
            first_token_ms=250,
        )
        return {"ok": True}

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.post("/test-generation/99")).status_code == 200
        assert (await client.post("/test-generation/1")).status_code == 200
    assert not operations._synthetic_request.get()
    await advance(now, 360, collector)
    metrics = (await collector.snapshot()).llm
    assert metrics.requests == metrics.successes == 1
    assert metrics.latency_buckets == [0, 1, 0, 0, 0, 0, 0, 0]
    assert metrics.first_token_buckets == [1, 0, 0, 0, 0, 0, 0, 0]


async def test_release_evidence_describes_counted_population_not_responding_process(
    fleet,
):
    _, sessions, now, config, a = fleet
    config.OPERATIONS_EXPECTED_PRODUCERS = 2
    b = operations.OperationsCounters(
        sessions,
        configuration(RELEASE_VERSION="next-release", OPERATIONS_EXPECTED_PRODUCERS=2),
        clock=lambda: now[0],
    )
    await publish_heartbeats(a, b)
    await a.record("login", "success")
    await b.record("login", "success")
    await b.record("login", "unexpected")
    await b.record("verification_confirm", "unexpected")
    await advance(now, 360, a, b)

    result = await a.snapshot()
    assert result.release == "test-release"
    assert result.environment == "staging"
    assert result.login.model_dump() == {"attempts": 3, "unexpected_failures": 1}
    evidence = result.release_evidence
    assert evidence.version == 1 and evidence.complete
    assert evidence.producer_releases == ["next-release", "test-release"]
    releases = {row.release: row for row in evidence.by_release}
    assert releases["test-release"].login.model_dump() == {
        "attempts": 1,
        "unexpected_failures": 0,
    }
    assert releases["next-release"].login.model_dump() == {
        "attempts": 2,
        "unexpected_failures": 1,
    }
    assert releases["next-release"].verification.redemption_attempts == 1
    assert releases["next-release"].verification.unexpected_redemption_failures == 1


async def test_release_overflow_is_explicit_without_truncating_fleet_totals(fleet):
    _, sessions, now, _, collector = fleet
    await collector.heartbeat()
    async with sessions() as db:
        await db.execute(
            OperationsBucket.__table__.insert(),
            [
                {
                    "minute": BASE,
                    "operation": "login",
                    "outcome": "success",
                    "release": f"release-{index:02d}",
                    "count": 1,
                }
                for index in range(17)
            ],
        )
        await db.commit()
    await advance(now, 360, collector)
    result = await collector.snapshot()
    assert result.complete
    assert result.login.attempts == 17
    assert not result.release_evidence.complete
    assert len(result.release_evidence.by_release) == 16


@pytest.mark.parametrize("loss", ["write_error", "cancelled_write", "missing_registry"])
async def test_missing_producer_and_lost_write_are_cross_process_gaps(
    fleet, monkeypatch, loss
):
    _, sessions, now, config, a = fleet
    config.OPERATIONS_EXPECTED_PRODUCERS = 2
    b = operations.OperationsCounters(sessions, config, clock=lambda: now[0])
    await publish_heartbeats(a, b)
    await advance(now, 360, a, b)
    assert (await b.snapshot()).complete

    if loss == "missing_registry":
        async with sessions() as db:
            await db.execute(
                delete(OperationsProducer).where(OperationsProducer.id == a.id)
            )
            await db.commit()
    else:

        def unavailable():
            if loss == "cancelled_write":
                raise asyncio.CancelledError()
            raise RuntimeError("PRIVATE connection detail")

        monkeypatch.setattr(a, "sessions", unavailable)
        # A failed/cancelled telemetry operation does not cancel the request.
        await a.record("login", "unexpected")
        monkeypatch.setattr(a, "sessions", sessions)
    await a.heartbeat()
    assert (await b.snapshot()).coverage == "producer_gap"
    await advance(now, 420, a, b)
    assert (await b.snapshot()).complete
    now[0] += 61
    await a.heartbeat()
    result = await a.snapshot()
    assert result.coverage == "producer_gap"
    assert not result.release_evidence.complete
    assert result.active_producers == 1
    await a.close()
    replacement = operations.OperationsCounters(sessions, config, clock=lambda: now[0])
    await publish_heartbeats(replacement, b)
    assert not (await replacement.snapshot()).complete


async def test_blocked_sql_does_not_hold_the_request_during_driver_cleanup(fleet):
    engine, sessions, _, _, collector = fleet
    async with sessions() as blocker:
        await blocker.execute(
            OperationsBucket.__table__.insert().values(
                minute=BASE,
                operation="login",
                outcome="unexpected",
                release="test-release",
                count=1,
            )
        )
        started = time.perf_counter()
        try:
            await collector.record("login", "unexpected")
            assert time.perf_counter() - started < 1
            assert collector.last_gap == BASE
        finally:
            await blocker.rollback()
    await collector.close()
    assert engine.pool.checkedout() == 0


async def test_heartbeat_cannot_attest_an_inflight_closed_window(fleet, monkeypatch):
    _, sessions, now, config, a = fleet
    config.OPERATIONS_EXPECTED_PRODUCERS = 2
    b = operations.OperationsCounters(sessions, config, clock=lambda: now[0])
    await publish_heartbeats(a, b)
    await advance(now, 360, a, b)
    now[0] = BASE + 419.9
    await b.heartbeat()
    entered, release = asyncio.Event(), asyncio.Event()

    @asynccontextmanager
    async def blocked_session():
        entered.set()
        await release.wait()
        raise RuntimeError("owned failed write")
        yield  # pragma: no cover -- models a failed session entry

    monkeypatch.setattr(a, "sessions", blocked_session)
    writing = asyncio.create_task(a.record("login", "unexpected"))
    try:
        await asyncio.wait_for(entered.wait(), 1)
        monkeypatch.setattr(a, "sessions", sessions)
        now[0] = BASE + 420.01
        assert await a.heartbeat()
        async with sessions() as db:
            producer = await db.get(OperationsProducer, a.id)
            assert producer.last_gap == 0
            assert producer.settled_until == BASE + 419
    finally:
        release.set()
        await writing
    now[0] = BASE + 460
    await b.heartbeat()
    now[0] = BASE + 480.2
    await b.heartbeat()
    result = await b.snapshot()
    assert result.active_producers == 2
    assert result.coverage == "producer_gap"


async def test_application_lifespan_owns_and_retires_its_producer(fleet, monkeypatch):
    from app import app_factory

    _, sessions, _, config, previous = fleet
    ready = asyncio.Event()
    heartbeat = operations.OperationsCounters.heartbeat

    async def observed_heartbeat(self):
        result = await heartbeat(self)
        ready.set()
        return result

    @asynccontextmanager
    async def no_external_services(_app):
        yield

    monkeypatch.setattr(operations, "get_async_session_factory", lambda: sessions)
    monkeypatch.setattr(operations.OperationsCounters, "heartbeat", observed_heartbeat)
    config.SENTRY_ENABLED = False
    monkeypatch.setattr(app_factory, "settings", config)
    monkeypatch.setattr(
        app_factory, "_owned_application_lifespan", no_external_services
    )
    async with app_factory.lifespan(FastAPI()):
        collector = operations.current()
        assert collector is not None and collector is not previous
        await asyncio.wait_for(ready.wait(), 2)
        async with sessions() as db:
            assert (await db.get(OperationsProducer, collector.id)).stopped_at is None
    assert operations.current() is previous
    async with sessions() as db:
        assert (await db.get(OperationsProducer, collector.id)).stopped_at is not None
    assert not any(
        task.get_name() in {"operations_heartbeat", "operations_sql"}
        for task in asyncio.all_tasks()
    )


async def test_scoped_health_endpoint_is_closed_and_noncacheable(fleet):
    _, _, now, config, collector = fleet
    app = FastAPI()
    app.include_router(health_routes.router)
    await collector.heartbeat()
    await advance(now, 360, collector)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for headers in (
            {},
            {"Authorization": "Bearer ordinary-user-token"},
            {"X-NoQuitLingo-Operations-Key": "wrong"},
        ):
            response = await client.get("/api/operations/health", headers=headers)
            assert response.status_code == 401
            assert response.headers["cache-control"] == "private, no-store"
        headers = {
            "X-NoQuitLingo-Operations-Key": config.OPERATIONS_READ_KEY.get_secret_value()
        }
        response = await client.get("/api/operations/health", headers=headers)
        assert response.status_code == 200
        assert response.json()["complete"] is True
        assert response.json()["release_evidence"] == {
            "version": 1,
            "complete": True,
            "producer_releases": ["test-release"],
            "by_release": [],
        }
        assert response.headers["cache-control"] == "private, no-store"
        config.NOQUITLINGO_LOCAL_PROFILE_ID = "local-profile"
        assert (
            await client.get("/api/operations/health", headers=headers)
        ).status_code == 404


async def test_real_auth_routes_bind_synthetics_and_measure_response_outcomes(
    fleet, monkeypatch
):
    _, sessions, now, _, collector = fleet
    app = FastAPI()
    app.include_router(auth_routes.router)
    app.add_middleware(operations.OperationsAuthMiddleware)
    app.dependency_overrides[auth_routes.get_async_session_factory] = lambda: sessions
    monkeypatch.setattr(
        auth_routes,
        "authenticate_user",
        AsyncMock(return_value=SimpleNamespace(is_active=True, locked_until=None)),
    )
    monkeypatch.setattr(
        auth_routes,
        "create_token_pair",
        lambda _: {
            "access_token": "test-token",
            "refresh_token": "test-refresh",
            "token_type": "bearer",
            "expires_in": 3600,
        },
    )
    await collector.heartbeat()
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        assert (
            await client.post(
                "/api/auth/login",
                json={"email": "ordinary@example.com", "password": "test-password"},
            )
        ).status_code == 200
        assert (
            await client.post(
                "/api/auth/token",
                data={"username": "synthetic@example.com", "password": "test-password"},
            )
        ).status_code == 200
        monkeypatch.setattr(
            auth_routes, "authenticate_user", AsyncMock(return_value=None)
        )
        assert (
            await client.post(
                "/api/auth/login",
                json={"email": "ordinary@example.com", "password": "bad"},
            )
        ).status_code == 401
        monkeypatch.setattr(
            auth_routes,
            "authenticate_user",
            AsyncMock(side_effect=RuntimeError("PRIVATE database failure")),
        )
        assert (
            await client.post(
                "/api/auth/login",
                json={"email": "ordinary@example.com", "password": "test-password"},
            )
        ).status_code == 500
        assert (
            await client.post(
                "/api/auth/login",
                json={"email": "synthetic@example.com", "password": "test-password"},
            )
        ).status_code == 500
    await advance(now, 360, collector)
    assert (await collector.snapshot()).login.model_dump() == {
        "attempts": 2,
        "unexpected_failures": 1,
    }


async def test_pre_service_verification_failures_are_counted_without_synthetics(
    fleet, monkeypatch
):
    from app.api.security import auth_deps

    _, _, now, _, collector = fleet
    app = FastAPI()
    app.include_router(auth_routes.router)
    app.add_middleware(operations.OperationsAuthMiddleware)

    def unavailable():
        raise RuntimeError("owned account query failure")

    app.dependency_overrides[auth_routes.get_async_session_factory] = lambda: (
        unavailable
    )
    subject = [1]
    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda *_args, **_kwargs: SimpleNamespace(user_id=subject[0]),
    )
    await collector.heartbeat()
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://test",
    ) as client:
        for user_id in (1, 99):
            subject[0] = user_id
            for endpoint, payload in (("send", {}), ("confirm", {"code": "123456"})):
                response = await client.post(
                    f"/api/auth/email-verification/{endpoint}",
                    json=payload,
                    headers={"Authorization": "Bearer fixture-token"},
                )
                assert response.status_code == 500
    await advance(now, 360, collector)
    result = (await collector.snapshot()).verification
    assert (result.send_attempts, result.send_failures) == (1, 1)
    assert (result.redemption_attempts, result.unexpected_redemption_failures) == (1, 1)


async def test_additive_schema_is_repeatable_without_changing_retained_data(fleet):
    engine, _, _, _, _ = fleet
    async with engine.begin() as connection:
        await connection.execute(
            text("CREATE TABLE retained_fixture (id INTEGER PRIMARY KEY, value TEXT)")
        )
        await connection.execute(
            text("INSERT INTO retained_fixture VALUES (1,'owned fixture')")
        )
        await connection.run_sync(upgrade_operations)
        await connection.run_sync(upgrade_operations)
        await connection.run_sync(downgrade_llm_operations)
        await connection.run_sync(upgrade_llm_operations)
        await connection.run_sync(upgrade_llm_operations)
        assert (
            await connection.scalar(
                text("SELECT value FROM retained_fixture WHERE id=1")
            )
            == "owned fixture"
        )
