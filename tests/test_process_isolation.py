from __future__ import annotations

import os
import time

import pytest

from app.services.core.process_isolation import (
    FreshProcessLimitError,
    run_in_fresh_process,
)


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
