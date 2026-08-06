from __future__ import annotations

import asyncio
import multiprocessing
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from typing import Any, TypeVar

_ProcessResult = TypeVar("_ProcessResult")
_SPAWN_CONTEXT = multiprocessing.get_context("spawn")


async def run_in_fresh_process(
    func: Callable[..., _ProcessResult], *args: Any
) -> _ProcessResult:
    """Run CPU-heavy work in a spawned process and recycle it after one call."""

    executor = ProcessPoolExecutor(max_workers=1, mp_context=_SPAWN_CONTEXT)
    try:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(executor, func, *args)
    finally:
        await asyncio.to_thread(executor.shutdown, wait=True, cancel_futures=True)
