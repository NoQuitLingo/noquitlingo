"""Bounded blocking storage work with cancellation-safe resource ownership.

An awaiter's cancellation cannot stop a running boto/file call. Drain it before
releasing its admission slot or owned input. Acquisition calls supply ``discard``
to close an unclaimed stream/lease. No DB session belongs inside this boundary.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from functools import partial
import logging
from typing import Generic, TypeVar

from app.services.core.s3_storage import S3StorageError

T = TypeVar("T")
logger = logging.getLogger(__name__)


class _WorkResult(Generic[T]):
    """Transfer the value out of executor/asyncio Futures exactly once."""

    __slots__ = ("_value",)

    def __init__(self, value: T):
        self._value = value

    def take(self) -> T:
        value = self._value
        del self._value
        return value


class _RetiringCall(Generic[T]):
    """Drop executor-held inputs before its Future notifies the async owner.

    A Future can finish while its executor WorkItem/callback frame is still live.
    That frame must retain neither a partial's input nor the actual output after
    the awaiting owner consumes it and retires its memory/resource reservation.
    Failure tracebacks still belong to the caller's drained-failure cleanup.
    """

    __slots__ = ("_call",)

    def __init__(self, operation: Callable[..., T], *args, **kwargs):
        self._call = partial(operation, *args, **kwargs)

    def __call__(self) -> _WorkResult[T]:
        try:
            return _WorkResult(self._call())
        finally:
            self._call = None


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
        owned_resources: int = 16,
    ) -> None:
        if workers < 1 or queued < 0 or queue_timeout <= 0 or owned_resources < 1:
            raise ValueError("Invalid storage work limits")
        self._pool = ThreadPoolExecutor(
            max_workers=workers, thread_name_prefix="managed-storage"
        )
        self._slots = asyncio.Semaphore(workers)
        self._limit = workers + queued
        self._queue_timeout = queue_timeout
        self._admitted = 0
        self._resource_limit = owned_resources
        self._resources = 0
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
                self._pool, _RetiringCall(operation, *args, **kwargs)
            )
            # The submitted callable now owns these until execution finishes.
            operation, args, kwargs = None, (), {}
            try:
                return (await asyncio.shield(future)).take()
            except asyncio.CancelledError:
                # Do not abandon the worker, even if cancellation happens twice.
                # Its failure is consumed, but the caller still observes cancel.
                try:
                    result = (await drain_task(future)).take()
                except Exception:
                    # Consume the worker error; cancellation remains authoritative.
                    raise asyncio.CancelledError from None
                try:
                    if discard is not None:
                        try:
                            discarded = await drain_task(
                                loop.run_in_executor(
                                    self._pool, _RetiringCall(discard, result)
                                )
                            )
                            discarded.take()
                        except Exception:
                            # Do not log the result, location, or provider exception.
                            logger.error("storage.discard_failed")
                finally:
                    # Cancellation's traceback must not retain a successful result.
                    result = None
                raise
        finally:
            if acquired:
                self._slots.release()
            self._admitted -= 1
            if self._admitted == 0 and self._resources == 0:
                self._idle.set()

    async def _close_owned(self, close, value):
        # Capacity was reserved before acquisition, not when teardown started.
        # Share the finite worker pool, but no ordinary queue cap/deadline may
        # discard a close. FIFO semaphore wait prevents new work bypassing it.
        async with self._slots:
            closed = await asyncio.get_running_loop().run_in_executor(
                self._pool, _RetiringCall(close, value)
            )
            closed.take()

    @asynccontextmanager
    async def resource(self, acquire, *args, close, **kwargs):
        """Bound accepted resources and guarantee close admission for each one.

        This reservation does not occupy a worker for the resource's lifetime:
        even a single-worker runtime can read and close a streamed body. At most
        ``owned_resources`` teardown waits can bypass normal queue admission.
        Shutdown waits for every owner, including idle bodies awaiting consumers.
        The caller must drain issued operations before exiting this scope.
        """
        if self._closed:
            raise S3StorageError("storage.closed")
        if self._resources >= self._resource_limit:
            raise S3StorageError("storage.busy", retryable=True)
        self._resources += 1
        self._idle.clear()
        try:
            value = await self.run(acquire, *args, discard=close, **kwargs)
            try:
                yield value
            finally:
                cleanup = asyncio.create_task(self._close_owned(close, value))
                try:
                    await asyncio.shield(cleanup)
                except asyncio.CancelledError:
                    try:
                        await drain_task(cleanup)
                    except Exception:
                        pass
                    raise
        finally:
            self._resources -= 1
            if self._admitted == 0 and self._resources == 0:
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
