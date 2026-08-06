import asyncio
import logging

import pytest

from app.services.content.index.content_index_coordinator import (
    ContentIndexCoordinator,
    ContentIndexRunContext,
)


class FakeStateRepository:
    def __init__(self) -> None:
        self.generations: dict[str, int] = {}
        self.rerun_requested: dict[str, bool] = {}
        self.finished: list[tuple[str, int, dict]] = []
        self.failed: list[tuple[str, int, str]] = []
        self.reasons: list[tuple[str, str]] = []

    async def allocate_generation(self, scope: str, reason: str) -> int:
        self.reasons.append((scope, reason))
        generation = self.generations.get(scope, 0) + 1
        self.generations[scope] = generation
        return generation

    async def finish_generation(self, scope: str, generation: int, stats: dict) -> None:
        self.finished.append((scope, generation, stats))

    async def fail_generation(self, scope: str, generation: int, error: str) -> None:
        self.failed.append((scope, generation, error))

    async def request_rerun(self, scope: str, reason: str) -> None:
        self.rerun_requested[scope] = True
        self.reasons.append((scope, reason))

    async def consume_rerun(self, scope: str) -> bool:
        requested = self.rerun_requested.get(scope, False)
        self.rerun_requested[scope] = False
        return requested


@pytest.mark.asyncio
async def test_trigger_starts_background_scan_and_can_wait_for_idle():
    repo = FakeStateRepository()
    started = asyncio.Event()
    release = asyncio.Event()
    calls = []

    async def scanner(context: ContentIndexRunContext) -> dict:
        calls.append(context.generation)
        started.set()
        await release.wait()
        return {"indexed": 1}

    coordinator = ContentIndexCoordinator(repo)
    coordinator.register_scanner("reading", scanner)

    await coordinator.trigger("reading", reason="startup")
    assert coordinator.is_running("reading") is True
    await asyncio.wait_for(started.wait(), timeout=1)

    assert calls == [1]

    release.set()
    await coordinator.wait_for_idle("reading")
    assert coordinator.is_running("reading") is False


@pytest.mark.asyncio
async def test_run_now_logs_start_and_completion(caplog):
    repo = FakeStateRepository()

    async def scanner(context: ContentIndexRunContext) -> dict:
        return {"indexed": context.generation}

    coordinator = ContentIndexCoordinator(repo)
    coordinator.register_scanner("reading", scanner)
    caplog.set_level(
        logging.INFO,
        logger="app.services.content.index.content_index_coordinator",
    )

    await coordinator.run_now("reading", reason="manual")

    assert (
        "Content index scan started: scope=reading generation=1 reason=manual"
        in caplog.text
    )
    assert "Content index scan completed: scope=reading generation=1" in caplog.text


@pytest.mark.asyncio
async def test_run_now_reports_completion_with_item_failures(caplog):
    repo = FakeStateRepository()

    async def scanner(context: ContentIndexRunContext) -> dict:
        return {"indexed": 3, "failed": 2}

    coordinator = ContentIndexCoordinator(repo)
    coordinator.register_scanner("reading", scanner)
    caplog.set_level(
        logging.INFO,
        logger="app.services.content.index.content_index_coordinator",
    )

    result = await coordinator.run_now("reading", reason="startup")

    assert result["status"] == "completed_with_failures"
    assert result["stats"]["failed"] == 2
    assert "outcome=completed_with_failures" in caplog.text
    assert repo.failed == []
    assert repo.finished == [("reading", 1, {"indexed": 3, "failed": 2})]


@pytest.mark.asyncio
async def test_trigger_during_running_scan_coalesces_one_follow_up_run():
    repo = FakeStateRepository()
    running = 0
    max_running = 0
    calls = []
    first_started = asyncio.Event()
    second_started = asyncio.Event()
    release_first = asyncio.Event()

    async def scanner(context: ContentIndexRunContext) -> dict:
        nonlocal running, max_running
        running += 1
        max_running = max(max_running, running)
        calls.append(context.generation)
        if context.generation == 1:
            first_started.set()
            await release_first.wait()
        if context.generation == 2:
            second_started.set()
        running -= 1
        return {"generation": context.generation}

    coordinator = ContentIndexCoordinator(repo)
    coordinator.register_scanner("reading", scanner)

    first = asyncio.create_task(coordinator.run_now("reading", reason="manual"))
    await asyncio.wait_for(first_started.wait(), timeout=1)

    result = await coordinator.run_now("reading", reason="manual-again")
    assert result["status"] == "rerun_requested"
    assert max_running == 1

    release_first.set()
    await asyncio.wait_for(second_started.wait(), timeout=1)
    final = await first

    assert final["status"] == "completed"
    assert final["runs"] == 2
    assert calls == [1, 2]
    assert max_running == 1


@pytest.mark.asyncio
async def test_waiting_run_waits_for_triggered_scan_and_requested_rerun():
    repo = FakeStateRepository()
    calls = []
    first_started = asyncio.Event()
    release_first = asyncio.Event()

    async def scanner(context: ContentIndexRunContext) -> dict:
        calls.append(context.reason)
        if context.reason == "startup":
            first_started.set()
            await release_first.wait()
        return {"reason": context.reason}

    coordinator = ContentIndexCoordinator(repo)
    coordinator.register_scanner("reading", scanner)

    await coordinator.trigger("reading", reason="startup")
    await asyncio.wait_for(first_started.wait(), timeout=1)

    waiter = asyncio.create_task(coordinator.run_now("reading", reason="units-miss"))
    await asyncio.sleep(0)
    assert waiter.done() is False

    release_first.set()
    result = await asyncio.wait_for(waiter, timeout=1)

    assert result["status"] == "completed"
    assert calls == ["startup", "rerun"]


@pytest.mark.asyncio
async def test_failed_scan_records_failure_and_does_not_finish():
    repo = FakeStateRepository()

    async def scanner(context: ContentIndexRunContext) -> dict:
        raise RuntimeError("boom")

    coordinator = ContentIndexCoordinator(repo)
    coordinator.register_scanner("reading", scanner)

    with pytest.raises(RuntimeError, match="boom"):
        await coordinator.run_now("reading", reason="manual")

    assert repo.finished == []
    assert repo.failed == [("reading", 1, "boom")]


@pytest.mark.asyncio
async def test_triggered_background_failure_is_logged(caplog):
    class _FailingAllocateRepository(FakeStateRepository):
        async def allocate_generation(self, scope: str, reason: str) -> int:
            raise RuntimeError("db unavailable")

    async def scanner(context: ContentIndexRunContext) -> dict:
        return {"indexed": 1}

    coordinator = ContentIndexCoordinator(_FailingAllocateRepository())
    coordinator.register_scanner("reading", scanner)
    caplog.set_level(
        logging.WARNING,
        logger="app.services.content.index.content_index_coordinator",
    )

    await coordinator.trigger("reading", reason="startup")
    for _ in range(3):
        await asyncio.sleep(0)

    assert (
        "Content index background task failed: scope=reading error=db unavailable"
        in caplog.text
    )


@pytest.mark.asyncio
async def test_run_now_rejects_unknown_scope():
    coordinator = ContentIndexCoordinator(FakeStateRepository())

    with pytest.raises(KeyError, match="No content index scanner registered"):
        await coordinator.run_now("unknown", reason="manual")
