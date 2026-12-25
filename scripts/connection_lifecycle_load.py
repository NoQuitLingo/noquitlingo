"""Controlled connection-lifecycle capacity harness.

The default mode runs the real auth and Collocation routers in-process against a
temporary pool-limited SQLite database and injects a delayed fake provider. An
external base URL requires explicit authorization for provider work so the
harness cannot accidentally create paid requests.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import sys
import tempfile
import time
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import AsyncIterator, Sequence
from unittest.mock import patch

import httpx


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))


@dataclass(frozen=True, slots=True)
class RequestSample:
    kind: str
    status: int
    elapsed_ms: float


def percentile(values: Sequence[float], quantile: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(float(value) for value in values)
    rank = max(0, math.ceil(max(0.0, min(1.0, quantile)) * len(ordered)) - 1)
    return ordered[rank]


def build_report(
    samples: Sequence[RequestSample],
    *,
    users: int,
    duration_seconds: float,
    provider_delay_seconds: float,
) -> dict[str, object]:
    core = [sample for sample in samples if sample.kind == "core"]
    slow = [sample for sample in samples if sample.kind == "slow"]
    failures = [
        sample for sample in samples if sample.status == 0 or sample.status >= 500
    ]
    queue_full = [sample for sample in slow if sample.status == 429]
    status_counts: dict[str, int] = {}
    for sample in samples:
        key = str(sample.status)
        status_counts[key] = status_counts.get(key, 0) + 1

    core_latencies = [sample.elapsed_ms for sample in core]
    return {
        "users": users,
        "duration_seconds": duration_seconds,
        "provider_delay_seconds": provider_delay_seconds,
        "requests": len(samples),
        "core_requests": len(core),
        "slow_requests": len(slow),
        "status_counts": status_counts,
        "core_p50_ms": round(percentile(core_latencies, 0.50), 2),
        "core_p95_ms": round(percentile(core_latencies, 0.95), 2),
        "core_p99_ms": round(percentile(core_latencies, 0.99), 2),
        "request_5xx_or_transport_rate": (
            round(len(failures) / len(samples), 6) if samples else 0.0
        ),
        "queue_full_count": len(queue_full),
        "queue_full_max_ms": round(
            max((sample.elapsed_ms for sample in queue_full), default=0.0),
            2,
        ),
    }


def report_meets_budgets(report: dict[str, object]) -> bool:
    return (
        int(report["core_requests"]) > 0
        and int(report["slow_requests"]) > 0
        and float(report["core_p95_ms"]) < 500
        and float(report["core_p99_ms"]) < 2_000
        and float(report["request_5xx_or_transport_rate"]) < 0.001
        and (
            int(report["queue_full_count"]) == 0
            or float(report["queue_full_max_ms"]) < 250
        )
    )


def _raise_failures(failures: Sequence[BaseException]) -> None:
    # Keep the first failure/cancellation (including its identity and message),
    # but also surface failures encountered while draining siblings or cleanup.
    distinct: list[BaseException] = []
    for failure in failures:
        if not any(failure is previous for previous in distinct):
            distinct.append(failure)
    if distinct:
        if len(distinct) > 1:
            raise distinct[0] from BaseExceptionGroup(
                "Additional failures while draining the load harness", distinct[1:]
            )
        raise distinct[0]


@asynccontextmanager
async def _in_process_client(
    args: argparse.Namespace,
) -> AsyncIterator[tuple[httpx.AsyncClient, dict[str, str], dict[str, int | str]]]:
    from fastapi import FastAPI
    from sqlalchemy import event
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.api.routers.core.auth import router as auth_router
    from app.api.routers.learning.sentence_study import router as sentence_router
    from app.core.db import get_async_session_factory
    from app.models.core.ai_consent_schemas import AiConsentUpdate
    from app.models.core.preferences_orm import UserPreference
    from app.models.orm import SentenceCollocationCache, User
    from app.services.core import ai_consent
    from app.services.core.auth import create_access_token
    from app.services.learning import sentence_study_service as service_module
    from app.services.learning.collocation_detection_service import (
        collocation_detection_coordinator,
    )
    from app.services.learning.sentence_study_service import sentence_study_service

    async with AsyncExitStack() as resources:
        directory = resources.enter_context(
            tempfile.TemporaryDirectory(prefix="noquitlingo-lifecycle-")
        )
        database_path = Path(directory) / "load.db"
        engine = create_async_engine(
            f"sqlite+aiosqlite:///{database_path}",
            pool_size=args.pool_size,
            max_overflow=0,
            pool_timeout=0.5,
        )
        resources.push_async_callback(engine.dispose)
        harness_pool: dict[str, int | str] = {
            "mode": "in_process",
            "configured_capacity": args.pool_size,
            "checked_out": 0,
            "max_checked_out": 0,
        }

        @event.listens_for(engine.sync_engine.pool, "checkout")
        def _track_checkout(*_args) -> None:
            checked_out = int(harness_pool["checked_out"]) + 1
            harness_pool["checked_out"] = checked_out
            harness_pool["max_checked_out"] = max(
                int(harness_pool["max_checked_out"]),
                checked_out,
            )

        @event.listens_for(engine.sync_engine.pool, "checkin")
        def _track_checkin(*_args) -> None:
            harness_pool["checked_out"] = max(
                0,
                int(harness_pool["checked_out"]) - 1,
            )

        session_factory = async_sessionmaker(
            engine,
            expire_on_commit=False,
            autoflush=False,
        )
        async with engine.begin() as connection:
            await connection.run_sync(User.__table__.create)
            await connection.run_sync(SentenceCollocationCache.__table__.create)
            await connection.run_sync(UserPreference.__table__.create)

        # Exercise real consent checks for the synthetic user and fake provider.
        # Never depend on the operator's configured routes or grants.
        disclosure = ai_consent.Disclosure(
            "lifecycle-fixture", ("Fixture provider",), ()
        )
        resources.enter_context(
            patch.object(
                ai_consent, "current_disclosures", lambda: {"phrase": disclosure}
            )
        )
        async with session_factory() as db:
            db.add(
                User(
                    id=1,
                    email="lifecycle-load@example.invalid",
                    hashed_password="not-used",
                    username="Lifecycle Load",
                    is_active=True,
                )
            )
            await db.commit()
            await ai_consent.update_ai_consent(
                db,
                "1",
                AiConsentUpdate(
                    feature="phrase",
                    enabled=True,
                    disclosure_version=disclosure.version,
                ),
            )

        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(sentence_router)
        app.dependency_overrides[get_async_session_factory] = lambda: session_factory
        token, _expires_at = create_access_token(
            {"sub": "1", "email": "lifecycle-load@example.invalid", "role": "user"}
        )

        original_generate = sentence_study_service.generate_collocations

        async def delayed_fake_provider(_sentence: str):
            await asyncio.sleep(args.provider_delay_seconds)
            return []

        sentence_study_service.generate_collocations = delayed_fake_provider
        resources.callback(
            setattr, sentence_study_service, "generate_collocations", original_generate
        )
        service_module._collocation_cache.clear()
        resources.callback(service_module._collocation_cache.clear)
        collocation_detection_coordinator.reset_for_tests()
        resources.callback(collocation_detection_coordinator.reset_for_tests)

        # The coordinator has no public drain lifecycle. Track its accepted
        # tasks, including completed/detached flights removed from _flights,
        # so neither their writes nor their failures can escape this owner.
        provider_tasks: list[asyncio.Task] = []
        original_start_flight = collocation_detection_coordinator._start_flight

        def track_flight(*args, **kwargs):
            flight = original_start_flight(*args, **kwargs)
            if flight.task is not None:
                provider_tasks.append(flight.task)
            return flight

        collocation_detection_coordinator._start_flight = track_flight
        resources.callback(
            setattr,
            collocation_detection_coordinator,
            "_start_flight",
            original_start_flight,
        )

        client = await resources.enter_async_context(
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://lifecycle.test",
                timeout=max(args.provider_delay_seconds + 10, 15),
            )
        )

        async def drain_provider_tasks() -> None:
            # No more requests can add flights. reset_for_tests() alone cancels
            # without joining, and must not run before these DB writes finish.
            outcomes = await asyncio.gather(*provider_tasks, return_exceptions=True)
            _raise_failures(
                [outcome for outcome in outcomes if isinstance(outcome, BaseException)]
            )

        resources.push_async_callback(drain_provider_tasks)
        yield client, {"Authorization": f"Bearer {token}"}, harness_pool


@asynccontextmanager
async def _external_client(
    args: argparse.Namespace,
) -> AsyncIterator[tuple[httpx.AsyncClient, dict[str, str], dict[str, int | str]]]:
    if not args.allow_external_provider_work:
        raise RuntimeError(
            "External slow-provider work requires --allow-external-provider-work"
        )
    token = os.getenv(args.access_token_env, "").strip()
    if not token:
        raise RuntimeError(
            f"External mode requires an access token in {args.access_token_env}"
        )

    async with httpx.AsyncClient(
        base_url=args.base_url.rstrip("/"),
        timeout=max(args.provider_delay_seconds + 30, 30),
    ) as client:
        yield client, {"Authorization": f"Bearer {token}"}, {"mode": "external"}


async def _record_request(
    samples: list[RequestSample],
    client: httpx.AsyncClient,
    headers: dict[str, str],
    *,
    kind: str,
    method: str,
    path: str,
    payload: dict[str, object] | None = None,
) -> None:
    started = time.perf_counter()
    status = 0
    try:
        response = await client.request(
            method,
            path,
            headers=headers,
            json=payload,
        )
        status = response.status_code
    except asyncio.CancelledError:
        status = 499
        raise
    except (httpx.HTTPError, asyncio.TimeoutError):
        status = 0
    finally:
        samples.append(
            RequestSample(
                kind=kind,
                status=status,
                elapsed_ms=(time.perf_counter() - started) * 1_000,
            )
        )


async def _run_load(args: argparse.Namespace) -> dict[str, object]:
    stop = asyncio.Event()
    failures: list[BaseException] = []

    async def own_lifetime() -> dict[str, object] | None:
        try:
            return await _run_load_owned(args, stop, failures)
        except BaseException as exc:
            failures.append(exc)
            return None

    # Own setup, requests, provider work and teardown in one task. Shielding just
    # gather() is insufficient: a second parent cancellation can interrupt an
    # async session close, client close or engine disposal during unwinding.
    owner = asyncio.create_task(own_lifetime())
    while not owner.done():
        try:
            await asyncio.shield(owner)
        except asyncio.CancelledError as exc:
            if not stop.is_set():
                failures.append(exc)
            stop.set()

    result = owner.result()
    _raise_failures(failures)
    assert result is not None
    return result


async def _run_load_owned(
    args: argparse.Namespace,
    stop: asyncio.Event,
    failures: list[BaseException],
) -> dict[str, object]:
    samples: list[RequestSample] = []
    client_context = (
        _external_client(args) if args.base_url else _in_process_client(args)
    )

    async with client_context as (client, headers, harness_environment):
        deadline = time.monotonic() + args.duration_seconds
        sequence = 0

        async def slow_worker(worker_id: int) -> None:
            nonlocal sequence
            while not stop.is_set() and time.monotonic() < deadline:
                sequence += 1
                sentence = (
                    f"Lifecycle capacity sentence {worker_id} {sequence} "
                    f"{time.monotonic_ns()}."
                )
                await _record_request(
                    samples,
                    client,
                    headers,
                    kind="slow",
                    method="POST",
                    path="/api/sentence-study/detect-collocations-batch",
                    payload={"sentences": [sentence], "learning_language": "en"},
                )

        async def core_worker(worker_id: int) -> None:
            index = worker_id
            while not stop.is_set() and time.monotonic() < deadline:
                path = args.core_path[index % len(args.core_path)]
                index += 1
                await _record_request(
                    samples,
                    client,
                    headers,
                    kind="core",
                    method="GET",
                    path=path,
                )
                await asyncio.sleep(0.05)

        async def own_worker(worker, worker_id: int) -> None:
            try:
                await worker(worker_id)
            except BaseException as exc:
                failures.append(exc)
                stop.set()

        workers = [
            asyncio.create_task(own_worker(slow_worker, worker_id))
            for worker_id in range(args.users)
        ]
        workers.extend(
            asyncio.create_task(own_worker(core_worker, worker_id))
            for worker_id in range(max(1, min(args.users, 4)))
        )
        # Workers record failures and stop new requests, without cancelling
        # accepted requests (whose active provider flights are shielded too).
        await asyncio.gather(*workers)

    report = build_report(
        samples,
        users=args.users,
        duration_seconds=args.duration_seconds,
        provider_delay_seconds=args.provider_delay_seconds,
    )
    report["harness_environment"] = dict(harness_environment)
    if not args.base_url:
        from app.services.core.runtime_metrics import runtime_metrics

        report["runtime_metrics_scope"] = "process_default_engine_and_admission"
        report["runtime_metrics"] = asdict(runtime_metrics.snapshot())
    report["budgets_passed"] = report_meets_budgets(report)
    return report


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run a controlled mixed DB/Collocation lifecycle load",
    )
    parser.add_argument(
        "--base-url",
        default="",
        help="External App URL. Omit for the safe in-process fake-provider mode.",
    )
    parser.add_argument("--users", type=int, default=5)
    parser.add_argument("--duration-seconds", type=float, default=10.0)
    parser.add_argument("--provider-delay-seconds", type=float, default=5.0)
    parser.add_argument("--pool-size", type=int, default=5)
    parser.add_argument(
        "--core-path",
        action="append",
        default=None,
        help="Repeatable authenticated GET path; defaults to /api/auth/me.",
    )
    parser.add_argument(
        "--access-token-env",
        default="NOQUITLINGO_LOAD_ACCESS_TOKEN",
        help="Environment variable containing the external-mode access token.",
    )
    parser.add_argument(
        "--allow-external-provider-work",
        action="store_true",
        help="Required acknowledgement before external Collocation cache misses.",
    )
    parser.add_argument("--assert-budgets", action="store_true")
    return parser


def _validate_args(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    if args.users < 1 or args.users > 100:
        parser.error("--users must be between 1 and 100")
    if args.duration_seconds <= 0:
        parser.error("--duration-seconds must be positive")
    if args.provider_delay_seconds < 0:
        parser.error("--provider-delay-seconds cannot be negative")
    if args.pool_size < 1:
        parser.error("--pool-size must be positive")
    if args.core_path is None:
        args.core_path = ["/api/auth/me"]
    if any(not path.startswith("/") for path in args.core_path):
        parser.error("every --core-path must start with /")


def main() -> int:
    parser = _parser()
    args = parser.parse_args()
    _validate_args(parser, args)
    try:
        report = asyncio.run(_run_load(args))
    except RuntimeError as exc:
        parser.error(str(exc))
    print(json.dumps(report, indent=2, sort_keys=True))
    return 2 if args.assert_budgets and not report["budgets_passed"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
