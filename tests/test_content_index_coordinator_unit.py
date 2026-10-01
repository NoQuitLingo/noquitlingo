import asyncio
import logging
import threading

import pytest

from app.services.content.index.content_index_coordinator import (
    CONTENT_INDEX_FAILURE,
    ContentIndexCoordinator,
    ContentIndexRunContext,
    content_index_counts,
)
from app.services.core.storage_work import StorageWork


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

    waiter = asyncio.create_task(coordinator.run_now("reading", reason="manual-again"))
    await asyncio.sleep(0)
    await coordinator.trigger("reading", reason="manual-third")
    assert not waiter.done()
    assert max_running == 1

    release_first.set()
    await asyncio.wait_for(second_started.wait(), timeout=1)
    final, joined = await asyncio.gather(first, waiter)

    assert joined == final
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
async def test_failed_scan_records_safe_failure_and_does_not_finish(caplog):
    repo = FakeStateRepository()

    async def scanner(context: ContentIndexRunContext) -> dict:
        raise RuntimeError("boom")

    coordinator = ContentIndexCoordinator(repo)
    coordinator.register_scanner("reading", scanner)

    with pytest.raises(RuntimeError, match="boom"):
        await coordinator.run_now("reading", reason="manual")

    assert repo.finished == []
    assert repo.failed == [("reading", 1, CONTENT_INDEX_FAILURE)]
    assert "boom" not in caplog.text
    assert any(
        getattr(record, "diagnostic_fields", {}).get("exception_class")
        == "RuntimeError"
        for record in caplog.records
    )
    assert all(record.exc_info is None for record in caplog.records)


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
    await asyncio.gather(coordinator._tasks["reading"], return_exceptions=True)
    await asyncio.sleep(0)

    assert "content.index.task_failed" in caplog.text
    assert caplog.records[-1].diagnostic_fields == {
        "scope": "reading",
        "exception_class": "RuntimeError",
    }
    assert "db unavailable" not in caplog.text


@pytest.mark.asyncio
async def test_run_now_rejects_unknown_scope():
    coordinator = ContentIndexCoordinator(FakeStateRepository())

    with pytest.raises(KeyError, match="No content index scanner registered"):
        await coordinator.run_now("unknown", reason="manual")


def test_counts_reject_ids_diagnostics_negative_and_non_integer_values():
    assert content_index_counts(
        {
            "rebuilt": 2,
            "failed": "private diagnostic",
            "scanned": True,
            "skipped": -1,
            "indexed_items": 1.5,
            "item_id": 999,
            "provider": "private://provider/key",
        }
    ) == {"rebuilt": 2}


@pytest.mark.asyncio
async def test_raw_stats_are_neither_persisted_returned_nor_logged(caplog):
    repo = FakeStateRepository()
    coordinator = ContentIndexCoordinator(repo)

    async def scanner(context):
        return {
            "rebuilt": 2,
            "failed": 0,
            "item_id": 99,
            "detail": "private://provider/key",
        }

    coordinator.register_scanner("reading", scanner)
    caplog.set_level(logging.INFO)
    result = await coordinator.run_now("reading", reason="manual")
    assert result["stats"] == {"rebuilt": 2, "failed": 0}
    assert repo.finished == [("reading", 1, {"rebuilt": 2, "failed": 0})]
    assert "private://" not in caplog.text
    assert "stats=" not in caplog.text
    await coordinator.aclose()


@pytest.mark.asyncio
async def test_scheduled_burst_is_bounded_to_one_private_task_per_scope():
    repo = FakeStateRepository()
    coordinator = ContentIndexCoordinator(repo)
    calls = []

    async def scanner(context):
        calls.append((context.scope, context.reason))
        return {"rebuilt": 1}

    scopes = ("reading", "visual-reading", "audiobook")
    for scope in scopes:
        coordinator.register_scanner(scope, scanner)
        for _ in range(20):
            await coordinator.trigger(scope, reason="manual")
    assert len(coordinator._tasks) == 3
    assert calls == []
    for scope in scopes:
        await coordinator.wait_for_idle(scope)
    assert sorted(calls) == sorted(
        (scope, reason) for scope in scopes for reason in ("manual", "rerun")
    )
    await coordinator.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("waiter_kind", ["run_now", "wait_for_idle"])
async def test_cancelled_waiter_drains_without_cancelling_shared_native_work(
    waiter_kind,
):
    repo = FakeStateRepository()
    coordinator = ContentIndexCoordinator(repo)
    work = StorageWork(workers=1)
    entered = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()

    def native_work():
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(5), "test must release its owned native work"
        return {"rebuilt": 1}

    async def scanner(context):
        return await work.run(native_work)

    coordinator.register_scanner("reading", scanner)
    if waiter_kind == "run_now":
        waiter = asyncio.create_task(coordinator.run_now("reading", reason="manual"))
    else:
        await coordinator.trigger("reading", reason="startup")
        waiter = asyncio.create_task(coordinator.wait_for_idle("reading"))
    try:
        await asyncio.wait_for(entered.wait(), timeout=1)
        private_task = coordinator._tasks["reading"]
        assert private_task is not waiter
        waiter.cancel()
        await asyncio.sleep(0)
        waiter.cancel()
        await asyncio.sleep(0)
        assert not waiter.done()
        assert coordinator.is_running("reading")
        assert private_task.cancelling() == 0
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(waiter, timeout=1)
        assert repo.finished == [("reading", 1, {"rebuilt": 1})]
        assert not coordinator.is_running("reading")
    finally:
        release.set()
        await coordinator.aclose()
        await work.aclose()


@pytest.mark.asyncio
async def test_close_drains_private_run_repeated_cancellation_without_cancelling_caller():
    repo = FakeStateRepository()
    coordinator = ContentIndexCoordinator(repo)
    work = StorageWork(workers=1)
    entered = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    caller_cancellations = []
    scanner_cancellations = []

    def native_work():
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(5), "test must release its owned native work"
        return {"rebuilt": 1}

    async def scanner(context):
        try:
            return await work.run(native_work)
        except asyncio.CancelledError:
            scanner_cancellations.append(asyncio.current_task().cancelling())
            # Even an owner that completes cleanup normally cannot schedule a rerun.
            return {"rebuilt": 1}

    async def caller():
        try:
            await coordinator.run_now("reading", reason="manual")
        finally:
            caller_cancellations.append(asyncio.current_task().cancelling())

    coordinator.register_scanner("reading", scanner)
    call = asyncio.create_task(caller())
    close = repeated_close = None
    try:
        await asyncio.wait_for(entered.wait(), timeout=1)
        await coordinator.trigger("reading", reason="queued-rerun")
        private_task = coordinator._tasks["reading"]
        close = asyncio.create_task(coordinator.aclose())
        for _ in range(20):
            if private_task.cancelling():
                break
            await asyncio.sleep(0)
        assert private_task.cancelling() == 1
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        repeated_close = asyncio.create_task(coordinator.aclose())
        await asyncio.sleep(0)
        assert not close.done()
        assert not repeated_close.done()
        assert not call.done()
        assert call.cancelling() == 0
        with pytest.raises(RuntimeError, match="closed"):
            await coordinator.trigger("reading", reason="after-close")
        with pytest.raises(RuntimeError, match="closed"):
            await coordinator.run_now("reading", reason="after-close")
        with pytest.raises(RuntimeError, match="closed"):
            coordinator.register_scanner("new", scanner)
        release.set()
        await asyncio.wait_for(asyncio.gather(call, repeated_close), timeout=1)
        with pytest.raises(asyncio.CancelledError):
            await close
        assert caller_cancellations == [0]
        assert scanner_cancellations == [1]
        assert repo.generations == {"reading": 1}
        assert not coordinator.is_running("reading")
    finally:
        release.set()
        await coordinator.aclose()
        await asyncio.gather(
            *(task for task in (call, close, repeated_close) if task is not None),
            return_exceptions=True,
        )
        await work.aclose()


@pytest.mark.asyncio
async def test_trigger_after_completed_task_starts_fresh_generation():
    repo = FakeStateRepository()
    coordinator = ContentIndexCoordinator(repo)

    async def scanner(context):
        return {"rebuilt": 1}

    coordinator.register_scanner("reading", scanner)
    assert (await coordinator.run_now("reading", reason="manual"))["runs"] == 1
    assert (await coordinator.run_now("reading", reason="manual"))["runs"] == 1
    assert repo.generations == {"reading": 2}
    await coordinator.aclose()
