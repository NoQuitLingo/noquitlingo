from __future__ import annotations

import asyncio
import json
import os
import subprocess
import threading
import time

import psutil
import pytest

from app.services.core.process_isolation import (
    FreshProcessLimitError,
    FreshProcessWorkerError,
    run_in_fresh_process,
)
from app.services.core import process_isolation
from tests.helpers.process_worker_fixtures import run_native_descendants


def _current_pid() -> int:
    return os.getpid()


def _sleep_for(seconds: float) -> str:
    time.sleep(seconds)
    return "finished"


def _allocate_and_sleep(size_bytes: int) -> int:
    payload = bytearray(size_bytes)
    payload[0] = 1
    time.sleep(2.0)
    return len(payload)


@pytest.mark.asyncio
async def test_bounded_fresh_process_returns_result_from_child() -> None:
    child_pid = await run_in_fresh_process(
        _current_pid,
        timeout_seconds=5.0,
        max_rss_bytes=128 * 1024 * 1024,
    )

    assert child_pid != os.getpid()


@pytest.mark.asyncio
async def test_bounded_fresh_process_terminates_on_timeout() -> None:
    with pytest.raises(FreshProcessLimitError, match="time limit"):
        await run_in_fresh_process(_sleep_for, 5.0, timeout_seconds=0.2)


@pytest.mark.asyncio
async def test_bounded_fresh_process_terminates_on_rss_limit() -> None:
    with pytest.raises(FreshProcessLimitError, match="RSS limit"):
        await run_in_fresh_process(
            _allocate_and_sleep,
            64 * 1024 * 1024,
            timeout_seconds=5.0,
            max_rss_bytes=32 * 1024 * 1024,
        )


def assert_native_descendants_stopped(marker):
    pids = json.loads(marker.read_text())
    assert len(pids) == 2
    for pid in pids:
        try:
            process = psutil.Process(pid)
            assert not process.is_running() or process.status() == psutil.STATUS_ZOMBIE
        except psutil.NoSuchProcess:
            pass


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["result", "error", "exit", "time", "rss"])
async def test_native_descendants_are_owned_after_every_worker_exit(tmp_path, mode):
    marker = tmp_path / "native-pids.json"
    # A same-executable process outside this worker must remain untouched.
    unrelated = subprocess.Popen(
        [psutil.Process().exe(), "-c", "import time; time.sleep(120)"]
    )
    try:
        operation = run_in_fresh_process(
            run_native_descendants,
            str(marker),
            mode,
            timeout_seconds=3 if mode == "time" else 15,
            max_rss_bytes=256 * 1024 * 1024 if mode == "rss" else None,
        )
        if mode == "result":
            assert await operation == "complete"
        else:
            error = {
                "error": RuntimeError,
                "exit": FreshProcessWorkerError,
                "time": FreshProcessLimitError,
                "rss": FreshProcessLimitError,
            }[mode]
            with pytest.raises(error):
                await operation
        assert_native_descendants_stopped(marker)
        assert unrelated.poll() is None
    finally:
        unrelated.kill()
        unrelated.wait()


@pytest.mark.asyncio
async def test_repeated_cancel_waits_for_native_tree_and_cleanup_thread(
    tmp_path, monkeypatch
):
    marker = tmp_path / "native-pids.json"
    entered, release = threading.Event(), threading.Event()
    cleanup = process_isolation._cleanup_bounded_process

    def pause(*args):
        entered.set()
        assert release.wait(10)
        cleanup(*args)

    monkeypatch.setattr(process_isolation, "_cleanup_bounded_process", pause)
    task = asyncio.create_task(
        run_in_fresh_process(
            run_native_descendants, str(marker), "cancel", timeout_seconds=30
        )
    )
    try:
        async with asyncio.timeout(15):
            while not marker.exists():
                await asyncio.sleep(0.01)
        task.cancel()
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0.02)
        task.cancel()
        assert not task.done()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert_native_descendants_stopped(marker)


@pytest.mark.asyncio
async def test_tree_admission_failure_does_not_start_user_work(tmp_path, monkeypatch):
    marker = tmp_path / "must-not-exist.json"

    def fail(pid):
        raise RuntimeError("tree admission failed")

    monkeypatch.setattr(process_isolation, "ProcessTree", fail)
    with pytest.raises(RuntimeError, match="tree admission failed"):
        await run_in_fresh_process(
            run_native_descendants, str(marker), "result", timeout_seconds=15
        )
    assert not marker.exists()
