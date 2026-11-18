"""Bounded, leased local inputs for jobs that genuinely require a file.

The shared disk budget also admits intake/parser scratch/prepared batches. It is
not a prerequisite for ordinary chapter/image/range reads. Only idle, owned cache
files may be evicted; caller directories and durable publications are untouched.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
import shutil
from threading import Lock
from uuid import uuid4

from app.services.core.managed_storage import (
    ManagedStorage,
    ObjectReceipt,
    StorageError,
)
from app.services.core.storage_scratch import ScratchSession
from app.services.core.storage_work import StorageWork, drain_task


class DiskReservation:
    def __init__(self, budget: DiskBudget, size: int, written_bytes: int = 0):
        self._budget = budget
        self.size = size
        self._written_bytes = written_bytes
        self._finished = False
        self._released = False

    def account_written(self, size: int) -> None:
        """Account monotonic durable transfer progress without releasing capacity."""
        with self._budget._lock:
            if (
                self._released
                or type(size) is not int
                or not self._written_bytes <= size <= self.size
            ):
                raise StorageError("storage.invalid_request")
            self._budget._unwritten -= size - self._written_bytes
            self._written_bytes = size

    def mark_written(self) -> None:
        with self._budget._lock:
            if not self._released:
                self._budget._unwritten -= self.size - self._written_bytes
                self._written_bytes = self.size
                self._finished = True

    def finish(self, size: int) -> None:
        """Shrink a completed intake reservation to its immutable measured bytes."""
        with self._budget._lock:
            if (
                self._released
                or self._finished
                or type(size) is not int
                or not self._written_bytes <= size <= self.size
            ):
                raise StorageError("storage.invalid_request")
            self._budget._unwritten -= self.size - self._written_bytes
            self._budget._used -= self.size - size
            self.size = size
            self._written_bytes = size
            self._finished = True

    def release(self) -> None:
        with self._budget._lock:
            if not self._released:
                self._budget._used -= self.size
                self._budget._unwritten -= self.size - self._written_bytes
                self._released = True

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.release()


class DiskBudget:
    """Shared physical-volume allowance, including pending writes and scratch.

    reserve() stats the filesystem and must run in a worker. Complete files and
    durable session offsets may account already-written bytes; their full logical
    capacity stays reserved. Uncommitted partial writes remain conservative.
    Restart restores existing bytes without requiring a second copy's free space.
    """

    def __init__(
        self,
        root: Path,
        *,
        total_bytes: int,
        min_free_bytes: int,
        free_bytes: Callable[[Path], int] | None = None,
    ):
        if total_bytes < 1 or min_free_bytes < 0:
            raise ValueError("Invalid disk limits")
        self.root = root.resolve()
        self.total_bytes = total_bytes
        self.min_free_bytes = min_free_bytes
        self._free = free_bytes or (lambda root: shutil.disk_usage(root).free)
        self._used = 0
        self._unwritten = 0
        self._lock = Lock()

    @property
    def used_bytes(self) -> int:
        with self._lock:
            return self._used

    def reserve(self, size: int, *, written_bytes: int = 0) -> DiskReservation:
        if (
            type(size) is not int
            or type(written_bytes) is not int
            or not 0 <= written_bytes <= size
        ):
            raise StorageError("storage.invalid_request")
        with self._lock:
            try:
                free = self._free(self.root)
            except OSError:
                raise StorageError("storage.local_io_failed") from None
            if (
                size + self._used > self.total_bytes
                or free < self.min_free_bytes + self._unwritten + size - written_bytes
            ):
                raise StorageError("storage.capacity_exhausted", retryable=True)
            self._used += size
            self._unwritten += size - written_bytes
            return DiskReservation(self, size, written_bytes)


@dataclass
class _Materialization:
    receipt: ObjectReceipt
    path: Path
    task: asyncio.Task | None = None
    reservation: DiskReservation | None = None
    users: int = 0
    ready: bool = False
    removed: bool = False
    removal: asyncio.Task | None = None


class StorageMaterializations:
    """Single-flight verified files, with an explicit lease until job completion.

    Construct on a worker during runtime setup. Its private process directory is
    disposable; a restart never turns cache presence into content inventory.
    """

    def __init__(
        self,
        root: Path,
        budget: DiskBudget,
        storage: ManagedStorage,
        work: StorageWork,
        *,
        retain: bool = True,
        max_entries: int = 128,
        max_fills: int = 2,
    ):
        if max_entries < 1 or max_fills < 1:
            raise ValueError("Invalid materialization limits")
        if not root.resolve().is_relative_to(budget.root):
            raise StorageError("storage.invalid_configuration")
        self._scratch = ScratchSession(root, "materialization")
        self.root = self._scratch.root
        self.budget = budget
        self.storage = storage
        self.work = work
        self._retain = retain
        self._max_entries = max_entries
        self._max_fills = max_fills
        self._entries: OrderedDict[ObjectReceipt, _Materialization] = OrderedDict()
        self._tasks: set[asyncio.Task] = set()
        self._garbage: list[_Materialization] = []
        self._admission = asyncio.Lock()
        self._users = 0
        self._idle = asyncio.Event()
        self._idle.set()
        self._closed = False
        self._shutdown = None

    async def _remove(self, entry: _Materialization) -> None:
        if entry.removed:
            return
        if entry.removal is None:
            # Detach synchronously, before scheduling unlink can yield. A new
            # consumer must join a new fill, never lease the pending victim.
            if self._entries.get(entry.receipt) is entry:
                del self._entries[entry.receipt]
            entry.removal = asyncio.create_task(self._unlink(entry))
        try:
            await asyncio.shield(entry.removal)
        except asyncio.CancelledError:
            await drain_task(entry.removal)
            raise
        except Exception:
            entry.removal = None
            raise

    async def _unlink(self, entry: _Materialization) -> None:
        if self._entries.get(entry.receipt) is entry:
            del self._entries[entry.receipt]
        try:
            await self.work.run(entry.path.unlink, missing_ok=True)
        except OSError:
            if entry not in self._garbage:
                self._garbage.append(entry)
            # Do not release capacity for a file we could not actually remove.
            raise StorageError("storage.local_io_failed") from None
        if entry.reservation is not None:
            entry.reservation.release()
        entry.removed = True
        if entry in self._garbage:
            self._garbage.remove(entry)

    async def _admit(self, entry: _Materialization) -> None:
        async with self._admission:
            while True:
                try:
                    if len(self._entries) > self._max_entries:
                        raise StorageError("storage.capacity_exhausted", retryable=True)
                    entry.reservation = await self.work.run(
                        self.budget.reserve,
                        entry.receipt.size_bytes,
                        discard=lambda reservation: reservation.release(),
                    )
                    return
                except StorageError as exc:
                    if exc.code != "storage.capacity_exhausted":
                        raise
                    victim = next(
                        (
                            e
                            for e in self._entries.values()
                            if e is not entry and e.ready and e.users == 0
                        ),
                        None,
                    )
                    if victim is None:
                        raise
                    await self._remove(victim)

    async def _build(self, entry: _Materialization) -> Path:
        try:
            await self._admit(entry)
            await self.work.run(self.storage.download, entry.receipt, entry.path)
            entry.reservation.mark_written()
            entry.ready = True
            return entry.path
        except BaseException:
            cleanup = asyncio.create_task(self._remove(entry))
            await drain_task(cleanup)
            raise

    def _done(self, task: asyncio.Task) -> None:
        self._tasks.discard(task)
        if not task.cancelled():
            task.exception()

    @asynccontextmanager
    async def acquire(self, receipt: ObjectReceipt):
        if self._closed:
            raise StorageError("storage.closed")
        entry = self._entries.get(receipt)
        if entry is None:
            if len(self._tasks) >= self._max_fills:
                raise StorageError("storage.busy", retryable=True)
            entry = _Materialization(receipt, self.root / uuid4().hex)
            self._entries[receipt] = entry
            entry.task = asyncio.create_task(self._build(entry))
            self._tasks.add(entry.task)
            entry.task.add_done_callback(self._done)
        self._entries.move_to_end(receipt)
        entry.users += 1
        self._users += 1
        self._idle.clear()
        try:
            path = await asyncio.shield(entry.task)
            # A caller may lend this path to native descendants which outlive a
            # crashed API. Do not infer their death from the API's lock alone.
            async with self.work.resource(
                self._scratch.expose, close=self._scratch.unexpose
            ):
                yield path
        finally:
            entry.users -= 1
            try:
                if entry.users == 0:
                    # Drain issued work, then recheck: another consumer may have
                    # joined while this canceled consumer was waiting for IO.
                    if not entry.task.done():
                        try:
                            await drain_task(entry.task)
                        except Exception:
                            pass
                    if entry.users == 0 and (
                        not self._retain or self._closed or not entry.ready
                    ):
                        await drain_task(asyncio.create_task(self._remove(entry)))
            finally:
                self._users -= 1
                if self._users == 0:
                    self._idle.set()

    async def evict_idle(self) -> int:
        """Explicit cache loss never removes inventory, leased files or sources."""
        removed = 0
        async with self._admission:
            for entry in list(self._entries.values()):
                if entry.ready and entry.users == 0:
                    await self._remove(entry)
                    removed += 1
        return removed

    async def _stop(self) -> None:
        if self._tasks:
            await asyncio.gather(*tuple(self._tasks), return_exceptions=True)
        await self._idle.wait()
        for entry in list(self._entries.values()) + self._garbage[:]:
            await self._remove(entry)
        await self.work.run(self._scratch.close)

    async def aclose(self) -> None:
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
