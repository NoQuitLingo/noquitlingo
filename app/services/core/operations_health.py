"""Bounded unsampled service outcomes shared across configured backend processes.

This is not product analytics: no account IDs, email, IP, requests, content or
exception text are persisted. A missing producer or lost write is a coverage gap.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from contextvars import Context, ContextVar
from dataclasses import dataclass
import hmac
import re
import sys
import time
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import delete, func, select, tuple_, update
from starlette.requests import ClientDisconnect

from app.core.db import get_async_session_factory, open_async_session
from app.db.upsert import insert_for_session
from app.models.core.operations_orm import OperationsBucket, OperationsProducer
from app.models.core.operations_schemas import (
    MAX_OPERATION_RELEASES,
    LLM_LATENCY_BOUNDS_MS,
    LLMHealth,
    LLMProviderHealth,
    LoginHealth,
    OperationsHealth,
    OperationsReleaseEvidence,
    OperationsReleaseHealth,
    VerificationHealth,
)
from app.services.core.deployment_runtime import (
    current as current_deployment,
    producer_sleep,
)
from app.services.core.observability import ApplicationError

Operation = Literal["login", "verification_send", "verification_confirm"]
Outcome = Literal["success", "expected", "unexpected", "ignored"]
_synthetic_request: ContextVar[bool] = ContextVar(
    "operations_synthetic_request", default=False
)
_http_observation: ContextVar[tuple[Operation, Observation] | None] = ContextVar(
    "operations_http_observation", default=None
)
_current: OperationsCounters | None = None


def _secret(value) -> str:
    return (
        value.get_secret_value()
        if hasattr(value, "get_secret_value")
        else str(value or "")
    )


def _release_label(value: str) -> str:
    return (
        value
        if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,127}", value)
        else "unknown"
    )


def enabled(config) -> bool:
    return bool(
        32 <= len(_secret(getattr(config, "OPERATIONS_READ_KEY", "")).strip()) <= 512
        and 1 <= getattr(config, "OPERATIONS_EXPECTED_PRODUCERS", 0) <= 64
        # Hosted runtime uses PostgreSQL. SQLite native connect hooks cannot
        # reliably cancel/drain within this nonessential caller budget.
        and str(getattr(config, "DATABASE_URL", "")).startswith(
            ("postgresql://", "postgresql+asyncpg://")
        )
        and not config.NOQUITLINGO_LOCAL_DATABASE_PATH.strip()
        and not config.NOQUITLINGO_LOCAL_PROFILE_ID.strip()
        and not config.NOQUITLINGO_EMBEDDED_BACKEND
        and not getattr(sys, "frozen", False)
    )


@dataclass
class Observation:
    outcome: Outcome = "success"

    def ignore(self) -> None:
        self.outcome = "ignored"


class OperationsCounters:
    def __init__(self, sessions, config, *, clock=time.time):
        self.sessions = sessions
        self.config = config
        self.clock = clock
        self.id = uuid4().hex
        self.started = int(clock())
        self.last_gap = 0
        self.pending: dict[object, int] = {}
        self.jobs: set[asyncio.Task] = set()
        self.closed = False
        self.last_cleanup = None
        self.release = _release_label(config.RELEASE_VERSION.strip())
        environment = getattr(config, "OPERATIONS_ENVIRONMENT", "").strip().lower()
        self.environment = (
            environment
            if environment in {"development", "staging", "production"}
            else "unknown"
        )

    def synthetic(self, user_id: int | None = None, email: str | None = None) -> bool:
        expected_id = self.config.OPERATIONS_SYNTHETIC_USER_ID
        expected_email = (
            _secret(self.config.OPERATIONS_SYNTHETIC_EMAIL).strip().casefold()
        )
        return bool(
            (expected_id > 0 and user_id == expected_id)
            or (
                expected_email
                and email
                and hmac.compare_digest(
                    expected_email.encode(), email.strip().casefold().encode()
                )
            )
        )

    async def _bounded(self, work, timeout):
        # Driver cancellation can itself wait for a blocked SQL statement. Keep
        # that cleanup owned and capped, but never make the request wait for it.
        now = int(self.clock())
        if len(self.jobs) >= 4:
            self.last_gap = max(self.last_gap, now)
            return None
        task = asyncio.create_task(work(), name="operations_sql", context=Context())
        self.jobs.add(task)

        def finished(done):
            self.jobs.discard(done)
            if not done.cancelled() and done.exception() is not None:
                self.last_gap = max(self.last_gap, now)

        task.add_done_callback(finished)
        try:
            done, _ = await asyncio.wait({task}, timeout=timeout)
            if done:
                if task.cancelled():
                    self.last_gap = max(self.last_gap, now)
                    return None
                return task.result()
            self.last_gap = max(self.last_gap, now)
            if not task.cancelling():
                task.cancel()
            return None
        except asyncio.CancelledError:
            self.last_gap = max(self.last_gap, now)
            if not task.done() and not task.cancelling():
                task.cancel()
            raise
        except Exception:
            self.last_gap = max(self.last_gap, now)
            return None

    async def record(
        self, operation: Operation, outcome: Outcome, *, synthetic=False
    ) -> None:
        if self.closed or not enabled(self.config) or synthetic or outcome == "ignored":
            return
        await self._bounded(lambda: self._record(operation, outcome), 0.3)

    async def _record(self, operation: Operation, outcome: Outcome) -> None:
        await self._record_many({(operation, outcome): 1})

    async def _record_many(self, counts) -> None:
        now = int(self.clock())
        pending = object()
        self.pending[pending] = now
        try:
            async with asyncio.timeout(0.25):
                async with open_async_session(self.sessions) as db:
                    statement = insert_for_session(db, OperationsBucket).values(
                        [
                            {
                                "minute": now // 60 * 60,
                                "operation": operation,
                                "outcome": outcome,
                                "release": self.release,
                                "count": count,
                            }
                            for (operation, outcome), count in counts.items()
                            if count > 0
                        ]
                    )
                    await db.execute(
                        statement.on_conflict_do_update(
                            index_elements=[
                                OperationsBucket.minute,
                                OperationsBucket.operation,
                                OperationsBucket.outcome,
                                OperationsBucket.release,
                            ],
                            set_={
                                "count": OperationsBucket.count
                                + statement.excluded.count
                            },
                        )
                    )
                    await db.commit()
        except asyncio.CancelledError:
            self.last_gap = max(self.last_gap, now)
            raise
        except Exception:
            # Never turn an observability storage failure into a failed login.
            # The next producer heartbeat publishes the loss; stale heartbeats
            # are also gaps. Do not log SQL parameters or the original exception.
            self.last_gap = max(self.last_gap, now)
        finally:
            self.pending.pop(pending, None)

    @asynccontextmanager
    async def observe(self, operation: Operation, *, user_id: int | None = None):
        observation = Observation()
        try:
            yield observation
        except (asyncio.CancelledError, ClientDisconnect):
            observation.ignore()
            raise
        except (ApplicationError, HTTPException) as exc:
            observation.outcome = (
                "unexpected"
                if getattr(exc, "infrastructure_failure", False)
                else "expected"
                if exc.status_code < 500 or getattr(exc, "expected", False)
                else "unexpected"
            )
            raise
        except Exception:
            observation.outcome = "unexpected"
            raise
        finally:
            # A covered HTTP request owns its one final outcome, including
            # dependency/response failures. Initial signup sends have no such
            # owner and must still be counted when registration swallows errors.
            http_observation = _http_observation.get()
            if http_observation is not None and http_observation[0] == operation:
                http_observation[1].outcome = observation.outcome
                if self.synthetic(user_id):
                    _synthetic_request.set(True)
            else:
                # Business SQL/provider scopes have already unwound.
                await self.record(
                    operation, observation.outcome, synthetic=self.synthetic(user_id)
                )

    async def heartbeat(self) -> bool:
        return bool(await self._bounded(self._heartbeat, 0.6))

    async def _heartbeat(self) -> bool:
        now = int(self.clock())
        try:
            async with asyncio.timeout(0.5):
                async with open_async_session(self.sessions) as db:
                    previous = await db.get(OperationsProducer, self.id)
                    if (previous is None and now - self.started > 60) or (
                        previous is not None
                        and (now - previous.last_seen > 60 or now < previous.last_seen)
                    ):
                        self.last_gap = max(self.last_gap, now)
                    statement = insert_for_session(db, OperationsProducer).values(
                        id=self.id,
                        started_at=self.started,
                        last_seen=now,
                        last_gap=self.last_gap,
                        settled_until=min([now, *self.pending.values()]),
                        stopped_at=None,
                        release=self.release,
                        llm_version=1,
                    )
                    await db.execute(
                        statement.on_conflict_do_update(
                            index_elements=[OperationsProducer.id],
                            set_={
                                "last_seen": now,
                                "last_gap": self.last_gap,
                                "settled_until": min([now, *self.pending.values()]),
                                "stopped_at": None,
                                "llm_version": 1,
                            },
                        )
                    )
                    hour = now // 3600
                    if self.last_cleanup != hour:
                        old = (
                            select(
                                OperationsBucket.minute,
                                OperationsBucket.operation,
                                OperationsBucket.outcome,
                                OperationsBucket.release,
                            )
                            .where(OperationsBucket.minute < now - 7 * 86400)
                            .limit(1000)
                        )
                        await db.execute(
                            delete(OperationsBucket).where(
                                tuple_(
                                    OperationsBucket.minute,
                                    OperationsBucket.operation,
                                    OperationsBucket.outcome,
                                    OperationsBucket.release,
                                ).in_(old)
                            )
                        )
                        old_producers = (
                            select(OperationsProducer.id)
                            .where(OperationsProducer.last_seen < now - 86400)
                            .limit(100)
                        )
                        await db.execute(
                            delete(OperationsProducer).where(
                                OperationsProducer.id.in_(old_producers)
                            )
                        )
                    await db.commit()
                    self.last_cleanup = hour
            return True
        except Exception:
            self.last_gap = max(self.last_gap, now)
            return False

    async def run(self) -> None:
        while True:
            await self.heartbeat()
            await producer_sleep(20)

    async def close(self) -> None:
        self.closed = True
        if current_deployment() is not None:
            # Managed shutdown must also finish SQL driver cancellation cleanup,
            # whose isolated Context intentionally bypasses request inheritance.
            if self.jobs:
                await asyncio.gather(*self.jobs, return_exceptions=True)
            await self._bounded(self._retire, 0.6)
            if self.jobs:
                await asyncio.gather(*self.jobs, return_exceptions=True)
            return
        for task in self.jobs:
            if not task.cancelling():
                task.cancel()
        if self.jobs:
            await asyncio.wait(self.jobs, timeout=0.5)
        await self._bounded(self._retire, 0.6)

    async def _retire(self) -> None:
        try:
            async with asyncio.timeout(0.5):
                async with open_async_session(self.sessions) as db:
                    await db.execute(
                        update(OperationsProducer)
                        .where(OperationsProducer.id == self.id)
                        .values(stopped_at=int(self.clock()))
                    )
                    await db.commit()
        except Exception:
            pass  # Expiry still makes an unretired producer stale.

    async def snapshot(self) -> OperationsHealth:
        result = await self._bounded(self._snapshot, 1.1)
        if result is None:
            raise RuntimeError("Operational coverage unavailable")
        return result

    async def _snapshot(self) -> OperationsHealth:
        now = int(self.clock())
        # One settled minute lets every fresh producer publish a lost-write
        # marker before a five-minute window can be declared complete.
        end = now // 60 * 60 - 60
        start = end - 300
        async with asyncio.timeout(1):
            async with open_async_session(self.sessions) as db:
                # Read coverage before counts: a producer's settled prefix is
                # published only after earlier counter writes have unwound.
                producers = (
                    await db.execute(
                        select(
                            OperationsProducer.started_at,
                            OperationsProducer.last_seen,
                            OperationsProducer.last_gap,
                            OperationsProducer.settled_until,
                            OperationsProducer.release,
                            OperationsProducer.llm_version,
                        ).where(
                            OperationsProducer.stopped_at.is_(None),
                            OperationsProducer.last_seen >= now - 60,
                        )
                    )
                ).all()
                rows = (
                    await db.execute(
                        select(
                            OperationsBucket.operation,
                            OperationsBucket.outcome,
                            func.sum(OperationsBucket.count),
                        )
                        .where(
                            OperationsBucket.minute >= start,
                            OperationsBucket.minute < end,
                        )
                        .group_by(OperationsBucket.operation, OperationsBucket.outcome)
                    )
                ).all()
                # Keep the legacy fleet totals independent of this bounded
                # breakdown. Excess release cardinality must not undercount them.
                release_rows = (
                    await db.execute(
                        select(
                            OperationsBucket.operation,
                            OperationsBucket.outcome,
                            OperationsBucket.release,
                            func.sum(OperationsBucket.count),
                        )
                        .where(
                            OperationsBucket.minute >= start,
                            OperationsBucket.minute < end,
                            OperationsBucket.operation.in_(
                                ("login", "verification_send", "verification_confirm")
                            ),
                        )
                        .group_by(
                            OperationsBucket.operation,
                            OperationsBucket.outcome,
                            OperationsBucket.release,
                        )
                        .order_by(
                            OperationsBucket.release,
                            OperationsBucket.operation,
                            OperationsBucket.outcome,
                        )
                        .limit(MAX_OPERATION_RELEASES * 3 * 3 + 1)
                    )
                ).all()
        counts = {
            (operation, outcome): int(count) for operation, outcome, count in rows
        }
        by_release = {}
        for operation, outcome, release, count in release_rows:
            values = by_release.setdefault(_release_label(release), {})
            key = (operation, outcome)
            values[key] = values.get(key, 0) + int(count)
        producer_releases = sorted({_release_label(row.release) for row in producers})
        releases = sorted(by_release)

        def summarize(values):
            def count(operation, outcome):
                return values.get((operation, outcome), 0)

            def attempts(operation):
                return count(operation, "success") + count(operation, "unexpected")

            return {
                "login": LoginHealth(
                    attempts=attempts("login"),
                    unexpected_failures=count("login", "unexpected"),
                ),
                "verification": VerificationHealth(
                    send_attempts=attempts("verification_send"),
                    send_failures=count("verification_send", "unexpected"),
                    redemption_attempts=attempts("verification_confirm"),
                    unexpected_redemption_failures=count(
                        "verification_confirm", "unexpected"
                    ),
                ),
            }

        coverage = "complete"
        if not enabled(self.config):
            coverage = "disabled"
        elif (
            len(producers) != self.config.OPERATIONS_EXPECTED_PRODUCERS
            or any(
                row.last_seen > now + 30
                or row.last_gap >= start
                or row.settled_until < end
                for row in producers
            )
            or self.last_gap >= start
        ):
            coverage = "producer_gap"
        elif any(row.started_at > start for row in producers):
            coverage = "warming_up"
        return OperationsHealth(
            generated_at=now * 1000,
            window_start=start * 1000,
            window_end=end * 1000,
            complete=coverage == "complete",
            coverage=coverage,
            expected_producers=self.config.OPERATIONS_EXPECTED_PRODUCERS,
            active_producers=len(producers),
            release=self.release,
            environment=self.environment,
            llm=summarize_llm(
                counts,
                complete=coverage == "complete"
                and all(row.llm_version == 1 for row in producers),
            ),
            release_evidence=OperationsReleaseEvidence(
                complete=(
                    coverage == "complete"
                    and self.environment != "unknown"
                    and len(release_rows) <= MAX_OPERATION_RELEASES * 3 * 3
                    and len(releases) <= MAX_OPERATION_RELEASES
                    and len(producer_releases) <= MAX_OPERATION_RELEASES
                    and "unknown" not in releases
                    and "unknown" not in producer_releases
                ),
                producer_releases=producer_releases[:MAX_OPERATION_RELEASES],
                by_release=[
                    OperationsReleaseHealth(
                        release=release, **summarize(by_release[release])
                    )
                    for release in releases[:MAX_OPERATION_RELEASES]
                ],
            ),
            **summarize(counts),
        )


def summarize_llm(values, *, complete: bool) -> LLMHealth:
    def count(operation, outcome):
        return values.get((operation, outcome), 0)

    def provider(role):
        failures = count(f"llm_{role}", "failure")
        return LLMProviderHealth(
            attempts=count(f"llm_{role}", "success") + failures,
            failures=failures,
        )

    successes = count("llm_final", "success")
    failures = count("llm_final", "failure")
    return LLMHealth(
        complete=complete,
        requests=successes + failures,
        successes=successes,
        failures=failures,
        blocked=count("llm_final", "blocked"),
        cancelled=count("llm_final", "cancelled"),
        fallback_requests=count("llm_route", "success") + count("llm_route", "failure"),
        fallback_successes=count("llm_route", "success"),
        primary=provider("primary"),
        fallback=provider("fallback"),
        latency_buckets=[count("llm_latency", f"b{index}") for index in range(8)],
        first_token_buckets=[
            count("llm_first_token", f"b{index}") for index in range(8)
        ],
    )


async def record_llm(
    attempts,
    *,
    outcome: str,
    fallback_used: bool,
    duration_ms: int,
    first_token_ms: int | None,
) -> None:
    """One atomic set of facts per completed generation, never prompts/identity.

    Attribute attempts and the final outcome to the completion minute, so a
    recovered primary failure cannot inflate the final-request denominator.
    """
    collector = _current
    if collector is None or collector.closed or not enabled(collector.config):
        return
    synthetic = _synthetic_request.get()
    if not synthetic:
        from app.services.usage.runtime import current_scope

        scope = current_scope.get()
        try:
            user_id = int(scope.account_key) if scope and scope.account_key else None
        except ValueError:
            user_id = None
        synthetic = collector.synthetic(user_id=user_id)
    if synthetic:
        return
    counts = dict(attempts)
    counts[("llm_final", outcome)] = 1
    if outcome in {"success", "failure"} and fallback_used:
        counts[("llm_route", outcome)] = 1
    if outcome == "success":
        bucket = sum(duration_ms > bound for bound in LLM_LATENCY_BOUNDS_MS)
        counts[("llm_latency", f"b{bucket}")] = 1
        if first_token_ms is not None:
            bucket = sum(first_token_ms > bound for bound in LLM_LATENCY_BOUNDS_MS)
            counts[("llm_first_token", f"b{bucket}")] = 1
    await collector._bounded(lambda: collector._record_many(counts), 0.3)


def current() -> OperationsCounters | None:
    return _current


def bind_login_identity(email: str) -> None:
    if _current is not None:
        _synthetic_request.set(_current.synthetic(email=email))


def bind_verified_identity(user_id: int) -> None:
    # Called only after JWT signature/type validation, before the account query.
    if _current is not None:
        _synthetic_request.set(_current.synthetic(user_id=user_id))


@asynccontextmanager
async def observe(operation: Operation, *, user_id: int):
    if _current is None:
        yield Observation()
    else:
        async with _current.observe(operation, user_id=user_id) as observation:
            yield observation


@asynccontextmanager
async def operations_lifespan(config):
    global _current
    if not enabled(config):
        yield
        return
    previous = _current
    collector = OperationsCounters(get_async_session_factory(), config)
    _current = collector
    deployment = current_deployment()

    def provider():
        return {"tasks": set(collector.jobs), "resources": 0}

    if deployment is not None:
        deployment.work_providers.append(provider)
        task = deployment.start_background("operations_heartbeat", collector.run)
    else:
        task = asyncio.create_task(collector.run(), name="operations_heartbeat")
    try:
        yield
    finally:
        if deployment is not None:
            await deployment.pause_background()
        else:
            task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        try:
            await collector.close()
        finally:
            if deployment is not None:
                deployment.work_providers.remove(provider)
            _current = previous


class OperationsAuthMiddleware:
    _operations: dict[str, Operation] = {
        "/api/auth/login": "login",
        "/api/auth/token": "login",
        "/api/auth/email-verification/send": "verification_send",
        "/api/auth/email-verification/confirm": "verification_confirm",
    }

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        collector = _current
        operation = self._operations.get(scope.get("path", ""))
        if scope["type"] != "http" or collector is None:
            await self.app(scope, receive, send)
            return
        if scope.get("method") != "POST" or operation is None:
            # JWT binding also identifies dedicated LLM synthetics. Give every
            # HTTP request its own marker and retire it even on cancellation.
            marker = _synthetic_request.set(False)
            try:
                await self.app(scope, receive, send)
            finally:
                _synthetic_request.reset(marker)
            return
        observation = Observation()
        marker = _synthetic_request.set(False)
        owner = _http_observation.set((operation, observation))
        status = 500
        cancelled = False

        async def observed_send(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, observed_send)
        except (asyncio.CancelledError, ClientDisconnect):
            cancelled = True
            raise
        finally:
            synthetic = _synthetic_request.get()
            _synthetic_request.reset(marker)
            _http_observation.reset(owner)
            if not cancelled:
                outcome = observation.outcome
                if status >= 500:
                    outcome = "unexpected"
                elif status >= 400 and outcome != "unexpected":
                    outcome = "expected"
                await collector.record(operation, outcome, synthetic=synthetic)
