"""Optional immutable-byte cache; one budget across retained, leased and fill bytes.

Use one instance for package metadata, member/image reads and compressed look-
ahead. Decoders reserve their temporary output here too. Keys are server-owned
exact receipt/range/representation tuples, never account overlays or credentials.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Hashable
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass

from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import drain_task


@dataclass
class _Entry:
    key: Hashable
    size: int
    speculative: bool
    charge: int
    users: int = 0
    data: bytes | None = None
    task: asyncio.Task | None = None
    retained: bool = False
    released: bool = False


class StorageReadCache:
    """Event-loop-owned, byte-bounded shared misses with independent leases."""

    def __init__(
        self,
        *,
        total_bytes: int = 64 * 1024**2,
        retained_bytes: int = 32 * 1024**2,
        max_entries: int = 256,
        max_fills: int = 8,
        speculative_fills: int = 1,
        speculative_bytes: int = 128 * 1024,
    ):
        if (
            not 0 <= retained_bytes <= total_bytes
            or total_bytes < 1
            or max_entries < 0
            or max_fills < 1
            or speculative_fills < 0
            or speculative_bytes < 0
        ):
            raise ValueError("Invalid read-cache limits")
        self._total = total_bytes
        self._retain = retained_bytes
        self._max_entries = max_entries
        self._max_fills = max_fills
        # Always leave foreground fill capacity; speculation cannot fill the pool.
        self._max_speculative = min(speculative_fills, max_fills - 1)
        self._max_speculative_bytes = speculative_bytes
        self._entries: OrderedDict[Hashable, _Entry] = OrderedDict()
        self._tasks: set[asyncio.Task] = set()
        self._used = 0
        self._retained = 0
        self._fills = 0
        self._speculative = 0
        self._speculative_bytes = 0
        self._users = 0
        self._idle = asyncio.Event()
        self._idle.set()
        self._closed = False
        self._shutdown = None

    @property
    def used_bytes(self) -> int:
        return self._used

    def _release(self, entry: _Entry) -> None:
        if entry.released:
            return
        entry.released = True
        if self._entries.get(entry.key) is entry:
            del self._entries[entry.key]
        self._used -= entry.charge
        entry.charge = 0
        if entry.retained:
            self._retained -= entry.size

    def _evict_idle(self, needed: int) -> None:
        # Abandon optional unused look-ahead before foreground retained content.
        candidates = sorted(self._entries.values(), key=lambda e: not e.speculative)
        for entry in candidates:
            if self._used + needed <= self._total:
                break
            if entry.users == 0 and entry.data is not None:
                self._release(entry)

    @contextmanager
    def reserve(self, size: int, *, speculative: bool = False):
        """Account decoder/temporary memory against the same global byte limit.

        A false speculative admission means skip it; foreground overload is a
        stable capacity error, not an empty success. No allocation precedes this.
        """
        if self._closed:
            raise StorageError("storage.closed")
        if type(size) is not int or size < 0:
            raise StorageError("storage.invalid_request")
        if not speculative:
            self._evict_idle(size)
        admitted = self._used + size <= self._total
        if speculative:
            admitted = (
                admitted
                and self._speculative_bytes + size <= self._max_speculative_bytes
            )
        if not admitted:
            if speculative:
                yield False
                return
            raise StorageError("storage.busy", retryable=True)
        self._used += size
        if speculative:
            self._speculative_bytes += size
        self._users += 1
        self._idle.clear()
        try:
            yield True
        finally:
            self._used -= size
            if speculative:
                self._speculative_bytes -= size
            self._users -= 1
            if self._users == 0:
                self._idle.set()

    async def _fill(
        self, entry: _Entry, loader: Callable[[], Awaitable[bytes]]
    ) -> bytes:
        payload = await loader()
        if not isinstance(payload, bytes) or len(payload) != entry.size:
            raise StorageError("storage.integrity_failed")
        entry.data = payload
        if (
            not self._closed
            and entry.users > 0
            and self._retained + entry.size <= self._retain
            and sum(e.retained for e in self._entries.values()) < self._max_entries
        ):
            entry.retained = True
            self._retained += entry.size
        return payload

    def _done(self, entry: _Entry, task: asyncio.Task, speculative_fill: bool) -> None:
        # A task canceled before its coroutine starts still owns a reservation.
        self._tasks.discard(task)
        self._fills -= 1
        if not entry.released:
            # Bounded range helpers can briefly hold a builder plus final bytes.
            self._used -= entry.charge - entry.size
            entry.charge = entry.size
        if speculative_fill:
            self._speculative -= 1
            self._speculative_bytes -= entry.size
        if entry.users == 0:
            self._release(entry)
        elif entry.data is None and self._entries.get(entry.key) is entry:
            del self._entries[entry.key]
        if not task.cancelled():
            task.exception()  # A canceled last waiter must not orphan an error.

    @asynccontextmanager
    async def read(
        self,
        key: Hashable,
        size: int,
        loader: Callable[[], Awaitable[bytes]],
        *,
        speculative: bool = False,
    ) -> AsyncIterator[bytes | None]:
        if self._closed:
            raise StorageError("storage.closed")
        if type(size) is not int or size < 0:
            raise StorageError("storage.invalid_request")
        entry = self._entries.get(key)
        if entry is not None and entry.size != size:
            raise StorageError("storage.invalid_reference")
        if entry is None:
            if not speculative:
                self._evict_idle(2 * size)
            fits = (
                self._used + 2 * size <= self._total and self._fills < self._max_fills
            )
            if speculative:
                fits = (
                    fits
                    and self._speculative < self._max_speculative
                    and self._speculative_bytes + size <= self._max_speculative_bytes
                )
            if not fits:
                if speculative:
                    yield None
                    return
                raise StorageError("storage.busy", retryable=True)
            entry = _Entry(key=key, size=size, speculative=speculative, charge=2 * size)
            self._entries[key] = entry
            self._used += entry.charge
            self._fills += 1
            if speculative:
                self._speculative += 1
                self._speculative_bytes += size
            entry.task = asyncio.create_task(self._fill(entry, loader))
            self._tasks.add(entry.task)
            entry.task.add_done_callback(
                lambda task: self._done(entry, task, speculative)
            )
        self._entries.move_to_end(key)
        entry.users += 1
        self._users += 1
        self._idle.clear()
        try:
            payload = await asyncio.shield(entry.task)
            # Only completed look-ahead can become ordinary retained demand;
            # keep in-flight speculative accounting unchanged until fill ends.
            if not speculative:
                entry.speculative = False
            yield payload
        finally:
            entry.users -= 1
            self._users -= 1
            if entry.users == 0 and not entry.retained:
                if entry.task.done():
                    self._release(entry)
                else:
                    if self._entries.get(key) is entry:
                        del self._entries[key]
                    entry.task.cancel()
                    # Keep the caller's object/file lease until actual IO drains.
                    # Canceling one of several consumers never reaches this path.
                    try:
                        await drain_task(entry.task)
                    except (asyncio.CancelledError, Exception):
                        pass
            if self._users == 0:
                self._idle.set()

    async def _stop(self) -> None:
        if self._tasks:
            await asyncio.gather(*tuple(self._tasks), return_exceptions=True)
        await self._idle.wait()
        for entry in list(self._entries.values()):
            self._release(entry)

    async def aclose(self) -> None:
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
