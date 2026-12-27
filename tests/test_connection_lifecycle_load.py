import asyncio
import tempfile
import time
from argparse import Namespace
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import TimeoutError as SQLAlchemyTimeoutError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.db import get_async_session_factory
from app.services.learning.collocation_detection_service import (
    collocation_admission,
    collocation_detection_coordinator,
)
from app.services.learning.sentence_study_service import sentence_study_service
from scripts import connection_lifecycle_load as load_harness

from app.services.core.runtime_metrics import runtime_metrics
from scripts.connection_lifecycle_load import (
    RequestSample,
    _run_load,
    build_report,
    percentile,
    report_meets_budgets,
)


def test_capacity_report_percentiles_and_budgets():
    assert percentile([40, 10, 30, 20], 0.95) == 40
    samples = [
        RequestSample(kind="core", status=200, elapsed_ms=100),
        RequestSample(kind="core", status=200, elapsed_ms=200),
        RequestSample(kind="slow", status=429, elapsed_ms=20),
    ]

    report = build_report(
        samples,
        users=5,
        duration_seconds=10,
        provider_delay_seconds=5,
    )

    assert report["core_p95_ms"] == 200
    assert report["queue_full_max_ms"] == 20
    assert report_meets_budgets(report) is True

    failed = dict(report)
    failed["core_p95_ms"] = 500
    assert report_meets_budgets(failed) is False


@pytest.mark.asyncio
async def test_safe_in_process_capacity_mode_uses_fake_provider():
    checkout_timeouts_before = runtime_metrics.snapshot().checkout_timeout_count
    report = await _run_load(
        Namespace(
            access_token_env="NOQUITLINGO_LOAD_ACCESS_TOKEN",
            allow_external_provider_work=False,
            base_url="",
            core_path=["/api/auth/me"],
            duration_seconds=0.4,
            pool_size=1,
            provider_delay_seconds=0.1,
            users=2,
        )
    )

    assert report["core_requests"] > 0
    assert report["slow_requests"] > 0
    assert report["status_counts"] == {
        "200": report["core_requests"] + report["slow_requests"]
    }
    assert (
        report["runtime_metrics"]["checkout_timeout_count"] == checkout_timeouts_before
    )
    assert report["runtime_metrics_scope"] == "process_default_engine_and_admission"
    assert report["harness_environment"]["configured_capacity"] == 1
    assert report["harness_environment"]["max_checked_out"] <= 1
    assert report["status_counts"].get("499", 0) == 0


@pytest.mark.asyncio
async def test_capacity_harness_drains_in_flight_requests_before_cleanup():
    report = await _run_load(
        Namespace(
            access_token_env="NOQUITLINGO_LOAD_ACCESS_TOKEN",
            allow_external_provider_work=False,
            base_url="",
            core_path=["/api/auth/me"],
            duration_seconds=0.05,
            pool_size=1,
            provider_delay_seconds=0.2,
            users=1,
        )
    )

    assert report["slow_requests"] > 0
    assert report["status_counts"].get("499", 0) == 0
    assert report["harness_environment"]["checked_out"] == 0


def _controlled_args():
    return Namespace(
        access_token_env="NOQUITLINGO_LOAD_ACCESS_TOKEN",
        allow_external_provider_work=False,
        base_url="",
        core_path=["/api/auth/me"],
        duration_seconds=60,
        pool_size=1,
        provider_delay_seconds=0,
        users=1,
    )


@pytest.fixture
def harness_probe(monkeypatch):
    """Observe real client/SQLite teardown, with event gates rather than sleeps."""
    probe = SimpleNamespace(
        events=[],
        checkouts_at_cleanup=[],
        tasks=set(),
        provider=None,
        client=None,
        engine=None,
        stop=None,
        original_start_flight=collocation_detection_coordinator._start_flight,
        context_exiting=asyncio.Event(),
        dispose_started=asyncio.Event(),
        release_dispose=asyncio.Event(),
    )
    probe.release_dispose.set()
    original_context = load_harness._in_process_client
    original_owned = load_harness._run_load_owned
    original_client_exit = httpx.AsyncClient.__aexit__
    original_dispose = AsyncEngine.dispose
    original_cleanup = tempfile.TemporaryDirectory.cleanup

    async def observe_owned(args, stop, failures):
        probe.stop = stop
        probe.tasks.add(asyncio.current_task())
        return await original_owned(args, stop, failures)

    @asynccontextmanager
    async def observe_context(args):
        async with original_context(args) as resources:
            probe.client, _headers, probe.environment = resources
            app = probe.client._transport.app
            probe.factory = app.dependency_overrides[get_async_session_factory]()
            probe.engine = probe.factory.kw["bind"]
            probe.pool = probe.engine.pool
            probe.directory = Path(probe.engine.url.database).parent
            if probe.provider is not None:
                sentence_study_service.generate_collocations = probe.provider
            try:
                yield resources
            finally:
                probe.context_exiting.set()

    def record_cleanup(event):
        probe.events.append(event)
        probe.checkouts_at_cleanup.append(probe.pool.checkedout())

    async def observe_client_exit(client, *args):
        if client is probe.client:
            record_cleanup("client_close")
        return await original_client_exit(client, *args)

    async def observe_dispose(engine, *args, **kwargs):
        if engine is probe.engine:
            record_cleanup("dispose_start")
            probe.dispose_started.set()
            await probe.release_dispose.wait()
        await original_dispose(engine, *args, **kwargs)
        if engine is probe.engine:
            record_cleanup("dispose_end")

    def observe_cleanup(directory):
        if probe.engine is not None and Path(directory.name) == probe.directory:
            record_cleanup("directory_cleanup")
        return original_cleanup(directory)

    monkeypatch.setattr(load_harness, "_run_load_owned", observe_owned)
    monkeypatch.setattr(load_harness, "_in_process_client", observe_context)
    monkeypatch.setattr(httpx.AsyncClient, "__aexit__", observe_client_exit)
    monkeypatch.setattr(AsyncEngine, "dispose", observe_dispose)
    monkeypatch.setattr(tempfile.TemporaryDirectory, "cleanup", observe_cleanup)
    return probe


def _control_deadline(monkeypatch):
    now = [0.0]
    # Only replace the harness clock, not asyncio's or SQLAlchemy's clocks.
    monkeypatch.setattr(
        load_harness,
        "time",
        SimpleNamespace(
            monotonic=lambda: now[0],
            monotonic_ns=time.monotonic_ns,
            perf_counter=time.perf_counter,
        ),
    )
    return now


async def _cancel_again(task):
    for _ in range(3):
        task.cancel("later cancellation")
        # Deliver each cancellation separately, rather than coalescing cancel().
        await asyncio.sleep(0)


def _assert_drained(probe, baseline_tasks, original_provider):
    assert probe.client.is_closed
    assert probe.pool.checkedout() == 0
    assert probe.environment["checked_out"] == 0
    assert not probe.directory.exists()
    assert all(task.done() for task in probe.tasks)
    assert not (asyncio.all_tasks() - baseline_tasks)
    assert not collocation_detection_coordinator.in_flight_keys
    assert (
        collocation_detection_coordinator._start_flight == probe.original_start_flight
    )
    assert collocation_admission.active_count == 0
    assert collocation_admission.queued_count == 0
    assert sentence_study_service.generate_collocations == original_provider
    assert probe.checkouts_at_cleanup == [0, 0, 0, 0]
    assert probe.events[-4:] == [
        "client_close",
        "dispose_start",
        "dispose_end",
        "directory_cleanup",
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["success", "failure", "cancel", "two_failures"])
async def test_owned_requests_finish_before_teardown(
    monkeypatch, harness_probe, outcome
):
    probe = harness_probe
    baseline_tasks = asyncio.all_tasks()
    original_provider = sentence_study_service.generate_collocations
    now = _control_deadline(monkeypatch)
    held = asyncio.Event()
    release = asyncio.Event()
    release_core = asyncio.Event()
    core_finished = asyncio.Event()
    first_error = SQLAlchemyTimeoutError("original checkout timeout")
    second_error = ValueError("held sibling failure")

    async def controlled_request(samples, _client, _headers, *, kind, **_kwargs):
        task = asyncio.current_task()
        assert task not in probe.tasks, "worker accepted a new request after stopping"
        probe.tasks.add(task)
        if kind == "slow":
            async with probe.factory() as session:
                await session.execute(text("SELECT 1"))
                held.set()
                await release.wait()
            probe.events.append("request_finished")
            if outcome == "two_failures":
                raise second_error
        else:
            await release_core.wait()
            core_finished.set()
            if outcome in {"failure", "two_failures"}:
                raise first_error
        samples.append(RequestSample(kind=kind, status=200, elapsed_ms=1))

    monkeypatch.setattr(load_harness, "_record_request", controlled_request)
    runner = asyncio.create_task(_run_load(_controlled_args()))
    try:
        await asyncio.wait_for(held.wait(), 5)
        if outcome == "success":
            now[0] = 61
        release_core.set()
        await asyncio.wait_for(core_finished.wait(), 5)
        if outcome == "cancel":
            runner.cancel("original parent cancellation")
        if outcome != "success":
            await asyncio.wait_for(probe.stop.wait(), 5)
            await _cancel_again(runner)
        assert not runner.done()
        assert not probe.client.is_closed
        assert probe.directory.exists()
        assert probe.pool.checkedout() == 1
        assert not probe.checkouts_at_cleanup
    finally:
        release.set()
        release_core.set()
        results = await asyncio.wait_for(
            asyncio.gather(runner, return_exceptions=True), 5
        )

    if outcome in {"failure", "two_failures"}:
        assert results[0] is first_error
        if outcome == "two_failures":
            assert first_error.__cause__.exceptions == (second_error,)
    elif outcome == "cancel":
        assert isinstance(results[0], asyncio.CancelledError)
        # gather(return_exceptions=True) constructs a fresh CancelledError. Read
        # the original from the completed task to verify its message survives.
        with pytest.raises(
            asyncio.CancelledError, match="original parent cancellation"
        ):
            runner.result()
    else:
        assert results[0]["status_counts"] == {"200": 2}
    assert probe.events[0] == "request_finished"
    _assert_drained(probe, baseline_tasks, original_provider)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "outcome", ["success", "failure", "early_failure", "cancel", "cancel_and_failure"]
)
async def test_detached_provider_drains_before_client_and_database_cleanup(
    monkeypatch, harness_probe, outcome
):
    probe = harness_probe
    baseline_tasks = asyncio.all_tasks()
    original_provider = sentence_study_service.generate_collocations
    original_record = load_harness._record_request
    original_persist = sentence_study_service.persist_collocations
    now = _control_deadline(monkeypatch)
    started = asyncio.Event()
    release = asyncio.Event()
    detached = asyncio.Event()
    provider_settled = asyncio.Event()
    provider_fails = outcome in {"failure", "early_failure", "cancel_and_failure"}
    parent_cancels = outcome in {"cancel", "cancel_and_failure"}
    provider_error = RuntimeError("detached provider failure")
    probe.release_dispose.clear()

    async def provider(_sentence):
        task = asyncio.current_task()
        probe.tasks.add(task)
        task.add_done_callback(lambda _task: provider_settled.set())
        assert probe.pool.checkedout() == 0
        started.set()
        await release.wait()
        probe.events.append("provider_finished")
        if provider_fails:
            raise provider_error
        return []

    async def persist(*args, **kwargs):
        result = await original_persist(*args, **kwargs)
        probe.events.append("provider_persisted")
        return result

    async def controlled_request(samples, client, headers, *, kind, **kwargs):
        probe.tasks.add(asyncio.current_task())
        if kind == "slow":
            request = asyncio.create_task(
                original_record(samples, client, headers, kind=kind, **kwargs)
            )
            probe.tasks.add(request)
            await started.wait()
            now[0] = 61
            request.cancel("HTTP waiter disconnected")
            result = await asyncio.gather(request, return_exceptions=True)
            assert isinstance(result[0], asyncio.CancelledError)
            if outcome == "early_failure":
                release.set()
                await provider_settled.wait()
                assert not collocation_detection_coordinator.in_flight_keys
            detached.set()
        else:
            await detached.wait()
            samples.append(RequestSample(kind=kind, status=200, elapsed_ms=1))

    probe.provider = provider
    monkeypatch.setattr(load_harness, "_record_request", controlled_request)
    monkeypatch.setattr(sentence_study_service, "persist_collocations", persist)
    runner = asyncio.create_task(_run_load(_controlled_args()))
    try:
        await asyncio.wait_for(probe.context_exiting.wait(), 5)
        assert started.is_set()
        assert not runner.done()
        if outcome != "early_failure":
            assert not probe.client.is_closed
            assert collocation_detection_coordinator.in_flight_keys
            assert probe.pool.checkedout() == 0
            assert not probe.checkouts_at_cleanup
        if parent_cancels:
            runner.cancel("original parent cancellation")
            await asyncio.wait_for(probe.stop.wait(), 5)
            await _cancel_again(runner)
            assert not runner.done()
        release.set()
        await asyncio.wait_for(probe.dispose_started.wait(), 5)
        # Repeated cancellation must not interrupt engine.dispose either.
        if parent_cancels:
            await _cancel_again(runner)
        assert not runner.done()
        assert probe.directory.exists()
        assert "directory_cleanup" not in probe.events
    finally:
        # A request rejected before provider dispatch cannot signal either
        # worker. Let both exit on a failed assertion instead of hanging teardown.
        now[0] = 61
        started.set()
        detached.set()
        release.set()
        probe.release_dispose.set()
        results = await asyncio.wait_for(
            asyncio.gather(runner, return_exceptions=True), 5
        )

    if parent_cancels:
        with pytest.raises(
            asyncio.CancelledError, match="original parent cancellation"
        ) as cancelled:
            runner.result()
        if provider_fails:
            assert cancelled.value.__cause__.exceptions == (provider_error,)
    elif provider_fails:
        assert results[0] is provider_error
    else:
        assert results[0]["status_counts"] == {"499": 1, "200": 1}
    assert probe.events[0] == "provider_finished"
    if provider_fails:
        assert "provider_persisted" not in probe.events
    else:
        assert probe.events[1] == "provider_persisted"
    _assert_drained(probe, baseline_tasks, original_provider)
