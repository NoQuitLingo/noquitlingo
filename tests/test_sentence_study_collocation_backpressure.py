from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest

from app.api.routers.learning import sentence_study as router
from app.services.core.observability import ApplicationError
from app.services.learning.collocation_detection_service import (
    CollocationAdmission,
    CollocationDetectionCoordinator,
    CollocationOverloadedError,
)
from app.services.learning.sentence_study_service import CollocationGenerationError
from app.services.usage import runtime as usage_runtime
from app.services.usage.service import CapacityLimits


pytestmark = pytest.mark.asyncio


class _Session:
    async def connection(self):
        return object()


@asynccontextmanager
async def _session_context():
    yield _Session()


def _session_factory():
    return _session_context()


def _payload() -> list[dict[str, Any]]:
    return [
        {
            "text": "useful phrase",
            "key_word": "phrase",
            "start_word_idx": 0,
            "end_word_idx": 1,
            "confidence": 0.9,
            "reasoning": "common expression",
            "difficulty": 2,
        }
    ]


class _Service:
    def __init__(self) -> None:
        self.memory: dict[str, list[dict[str, Any]]] = {}
        self.database: dict[str, list[dict[str, Any]]] = {}
        self.generate_calls: list[str] = []
        self.generate = None

    def get_collocation_cache_key(self, sentence: str) -> str:
        return sentence

    def get_collocations_from_memory(self, sentence: str):
        if sentence not in self.memory:
            return None
        return self.memory[sentence]

    async def load_collocations_from_db(self, _db, sentence: str):
        if sentence not in self.database:
            return None
        value = self.database[sentence]
        self.memory[sentence] = value
        return value

    async def generate_collocations(self, sentence: str):
        self.generate_calls.append(sentence)
        if self.generate is not None:
            return await self.generate(sentence)
        return _payload()

    async def persist_collocations(self, _db, sentence: str, collocations):
        self.database[sentence] = collocations
        self.memory[sentence] = collocations
        return collocations


def _coordinator(
    service: _Service,
    *,
    active: int = 1,
    queued: int = 1,
    timeout: float = 1,
) -> tuple[CollocationDetectionCoordinator, CollocationAdmission]:
    admission = CollocationAdmission(
        max_concurrent=active,
        max_queued=queued,
        queue_wait_timeout_seconds=timeout,
        retry_after_seconds=5,
    )
    return CollocationDetectionCoordinator(service, admission), admission


async def _wait_until(predicate, *, timeout: float = 1) -> None:
    async def wait_loop():
        while not predicate():
            await asyncio.sleep(0)

    await asyncio.wait_for(wait_loop(), timeout=timeout)


async def test_queue_full_warning_is_rate_limited(caplog) -> None:
    admission = CollocationAdmission(
        max_concurrent=1,
        max_queued=0,
        queue_wait_timeout_seconds=1,
        retry_after_seconds=5,
    )
    active = admission.reserve(allow_queue=True)
    assert active is not None

    with caplog.at_level(
        "WARNING",
        logger="app.services.learning.collocation_detection_service",
    ):
        for _ in range(3):
            with pytest.raises(CollocationOverloadedError):
                admission.reserve(allow_queue=True)

    assert (
        sum("Collocation admission overload" in item for item in caplog.messages) == 1
    )
    await active.release()


@pytest.fixture(autouse=True)
def _reset_router_state():
    router.collocation_detection_coordinator.reset_for_tests()
    router._collocation_prefetch_running.clear()
    yield
    router.collocation_detection_coordinator.reset_for_tests()
    router._collocation_prefetch_running.clear()


async def test_duplicate_sentences_share_one_provider_call() -> None:
    service = _Service()
    coordinator, _ = _coordinator(service)
    started = asyncio.Event()
    release = asyncio.Event()

    async def generate(_sentence: str):
        started.set()
        await release.wait()
        return _payload()

    service.generate = generate
    first = asyncio.create_task(
        coordinator.get_or_detect("Repeated sentence.", _session_factory)
    )
    await asyncio.wait_for(started.wait(), timeout=1)
    second = asyncio.create_task(
        coordinator.get_or_detect("Repeated sentence.", _session_factory)
    )
    await asyncio.sleep(0)

    release.set()
    first_result, second_result = await asyncio.gather(first, second)

    assert first_result == second_result
    assert service.generate_calls == ["Repeated sentence."]


async def test_cancelled_waiter_does_not_cancel_shared_active_detection() -> None:
    service = _Service()
    coordinator, _ = _coordinator(service)
    started = asyncio.Event()
    release = asyncio.Event()

    async def generate(_sentence: str):
        started.set()
        await release.wait()
        return _payload()

    service.generate = generate
    first = asyncio.create_task(
        coordinator.get_or_detect("Shared sentence.", _session_factory)
    )
    await asyncio.wait_for(started.wait(), timeout=1)
    second = asyncio.create_task(
        coordinator.get_or_detect("Shared sentence.", _session_factory)
    )
    await asyncio.sleep(0)

    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first

    release.set()
    result = await asyncio.wait_for(second, timeout=1)
    assert result[0]["text"] == "useful phrase"
    assert service.generate_calls == ["Shared sentence."]


async def test_finite_queue_rejects_without_starting_provider_work() -> None:
    service = _Service()
    coordinator, admission = _coordinator(service, active=1, queued=1)
    first_started = asyncio.Event()
    release = asyncio.Event()

    async def generate(sentence: str):
        if sentence == "first":
            first_started.set()
        await release.wait()
        return _payload()

    service.generate = generate
    first = asyncio.create_task(coordinator.get_or_detect("first", _session_factory))
    await asyncio.wait_for(first_started.wait(), timeout=1)
    second = asyncio.create_task(coordinator.get_or_detect("second", _session_factory))
    await _wait_until(lambda: admission.queued_count == 1)

    with pytest.raises(CollocationOverloadedError) as exc:
        await coordinator.get_or_detect("third", _session_factory)
    assert exc.value.reason == "queue_full"
    assert "third" not in service.generate_calls

    release.set()
    await asyncio.gather(first, second)


async def test_queue_wait_deadline_returns_retryable_overload() -> None:
    service = _Service()
    coordinator, admission = _coordinator(
        service,
        active=1,
        queued=1,
        timeout=0.01,
    )
    started = asyncio.Event()
    release = asyncio.Event()

    async def generate(sentence: str):
        if sentence == "first":
            started.set()
        await release.wait()
        return _payload()

    service.generate = generate
    first = asyncio.create_task(coordinator.get_or_detect("first", _session_factory))
    await asyncio.wait_for(started.wait(), timeout=1)

    with pytest.raises(CollocationOverloadedError) as exc:
        await coordinator.get_or_detect("second", _session_factory)
    assert exc.value.reason == "queue_timeout"
    assert admission.queued_count == 0
    assert "second" not in service.generate_calls

    release.set()
    await first


async def test_last_waiter_cancellation_removes_queued_work() -> None:
    service = _Service()
    coordinator, admission = _coordinator(service, active=1, queued=1)
    started = asyncio.Event()
    release = asyncio.Event()

    async def generate(sentence: str):
        if sentence == "first":
            started.set()
        await release.wait()
        return _payload()

    service.generate = generate
    first = asyncio.create_task(coordinator.get_or_detect("first", _session_factory))
    await asyncio.wait_for(started.wait(), timeout=1)
    queued = asyncio.create_task(coordinator.get_or_detect("queued", _session_factory))
    await _wait_until(lambda: admission.queued_count == 1)

    queued.cancel()
    with pytest.raises(asyncio.CancelledError):
        await queued
    await _wait_until(lambda: admission.queued_count == 0)
    assert "queued" not in service.generate_calls

    release.set()
    await first


async def test_cancelled_queue_owner_frees_slot_without_using_a_closed_scope(
    monkeypatch,
) -> None:
    runtime = usage_runtime.UsageRuntime(SimpleNamespace(USAGE_ENFORCEMENT="on"))
    runtime._service = SimpleNamespace(
        capacity=CapacityLimits(user_collocation_waiting_sentences=1)
    )
    monkeypatch.setattr(usage_runtime, "get_usage_runtime", lambda: runtime)
    service = _Service()
    coordinator, admission = _coordinator(service)
    active = admission.reserve(allow_queue=True)

    async def request(owner):
        async with usage_runtime.owned_usage_scope(owner, "read", []):
            return await coordinator.get_or_detect("shared", _session_factory)

    first = asyncio.create_task(request("a"))
    await _wait_until(lambda: admission.queued_count == 1)
    joined = asyncio.create_task(request("b"))
    await _wait_until(lambda: coordinator._flights["shared"].waiters == 2)
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    with pytest.raises(CollocationOverloadedError, match="queue_cancelled"):
        await joined
    assert not service.generate_calls

    async with usage_runtime.owned_usage_scope("a", "next", []):
        replacement = admission.reserve(allow_queue=True)
        await replacement.release()
    await active.release()
    assert await request("b") == _payload()


async def test_prefetch_never_consumes_a_foreground_queue_slot() -> None:
    service = _Service()
    coordinator, admission = _coordinator(service, active=1, queued=2)
    started = asyncio.Event()
    release = asyncio.Event()

    async def generate(_sentence: str):
        started.set()
        await release.wait()
        return _payload()

    service.generate = generate
    foreground = asyncio.create_task(
        coordinator.get_or_detect("foreground", _session_factory)
    )
    await asyncio.wait_for(started.wait(), timeout=1)

    assert await coordinator.prefetch("prefetch", _session_factory) is None
    assert admission.queued_count == 0
    assert "prefetch" not in service.generate_calls

    release.set()
    await foreground


async def test_queued_miss_rechecks_database_before_provider_call() -> None:
    service = _Service()
    coordinator, admission = _coordinator(service, active=1, queued=1)
    started = asyncio.Event()
    release = asyncio.Event()

    async def generate(sentence: str):
        if sentence == "first":
            started.set()
            await release.wait()
        return _payload()

    service.generate = generate
    first = asyncio.create_task(coordinator.get_or_detect("first", _session_factory))
    await asyncio.wait_for(started.wait(), timeout=1)
    second = asyncio.create_task(coordinator.get_or_detect("second", _session_factory))
    await _wait_until(lambda: admission.queued_count == 1)
    service.database["second"] = _payload()

    release.set()
    await asyncio.gather(first, second)
    assert service.generate_calls == ["first"]


async def test_provider_failure_is_not_persisted_as_empty_result() -> None:
    service = _Service()
    coordinator, admission = _coordinator(service)

    async def generate(_sentence: str):
        raise CollocationGenerationError("unavailable")

    service.generate = generate
    with pytest.raises(CollocationGenerationError):
        await coordinator.get_or_detect("failure", _session_factory)

    assert "failure" not in service.database
    assert admission.active_count == 0


async def test_batch_overload_returns_whole_batch_429_with_retry_after(
    monkeypatch,
) -> None:
    async def detect(sentence: str, _session_factory=None, *, cache_only=False):
        assert not cache_only
        if sentence == "busy":
            raise CollocationOverloadedError(
                reason="queue_full",
                retry_after_seconds=5,
            )
        await asyncio.sleep(0.05)
        return _payload()

    monkeypatch.setattr(router, "_get_or_detect_collocations_bounded", detect)

    with pytest.raises(ApplicationError) as exc:
        await router.detect_collocations_batch(
            router.DetectCollocationsBatchRequest(
                learning_language="en", sentences=["slow", "busy"]
            ),
            session_factory=_session_factory,
        )

    assert exc.value.status_code == 429
    assert exc.value.code == "collocation.busy"
    assert exc.value.retryable is True
    assert exc.value.diagnostic_fields == {
        "failure_reason": "queue_full",
        "batch_size": 2,
    }
    assert exc.value.headers == {"Retry-After": "5"}
