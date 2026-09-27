"""Bounded blocking storage work with cancellation-safe resource ownership.

An awaiter's cancellation cannot stop a running boto/file call. Drain it before
releasing its admission slot or owned input. Acquisition calls supply ``discard``
to close an unclaimed stream/lease. No DB session belongs inside this boundary.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import logging
from typing import TypeVar

from app.services.core.s3_storage import S3StorageError

T = TypeVar("T")
logger = logging.getLogger(__name__)


async def drain_task(task: asyncio.Future[T]) -> T:
    """Finish owned work even under repeated cancellation of the waiting task."""
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            continue
    return task.result()


class StorageWork:
    """One event-loop-owned worker pool; finite active and queued operations."""

    def __init__(
        self,
        *,
        workers: int = 4,
        queued: int = 8,
        queue_timeout: float = 5.0,
    ) -> None:
        if workers < 1 or queued < 0 or queue_timeout <= 0:
            raise ValueError("Invalid storage work limits")
        self._pool = ThreadPoolExecutor(
            max_workers=workers, thread_name_prefix="managed-storage"
        )
        self._slots = asyncio.Semaphore(workers)
        self._limit = workers + queued
        self._queue_timeout = queue_timeout
        self._admitted = 0
        self._closed = False
        self._idle = asyncio.Event()
        self._idle.set()
        self._shutdown: asyncio.Task[None] | None = None

    async def run(
        self,
        operation: Callable[..., T],
        *args,
        discard: Callable[[T], None] | None = None,
        **kwargs,
    ) -> T:
        if self._closed:
            raise S3StorageError("storage.closed")
        if self._admitted >= self._limit:
            raise S3StorageError("storage.busy", retryable=True)
        self._admitted += 1
        self._idle.clear()
        acquired = False
        try:
            try:
                async with asyncio.timeout(self._queue_timeout):
                    await self._slots.acquire()
                acquired = True
            except TimeoutError:
                raise S3StorageError("storage.busy", retryable=True) from None
            loop = asyncio.get_running_loop()
            future = loop.run_in_executor(
                self._pool, partial(operation, *args, **kwargs)
            )
            try:
                return await asyncio.shield(future)
            except asyncio.CancelledError:
                # Do not abandon the worker, even if cancellation happens twice.
                # Its failure is consumed, but the caller still observes cancel.
                try:
                    result = await drain_task(future)
                except Exception:
                    # Consume the worker error; cancellation remains authoritative.
                    raise asyncio.CancelledError from None
                if discard is not None:
                    try:
                        await drain_task(
                            loop.run_in_executor(self._pool, discard, result)
                        )
                    except Exception:
                        # Do not log the result, location, or provider exception.
                        logger.error("storage.discard_failed")
                raise
        finally:
            if acquired:
                self._slots.release()
            self._admitted -= 1
            if self._admitted == 0:
                self._idle.set()

    async def _stop(self) -> None:
        await self._idle.wait()
        await asyncio.to_thread(self._pool.shutdown, wait=True, cancel_futures=False)

    async def aclose(self) -> None:
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise

    async def __aenter__(self) -> StorageWork:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()
