"""Optional immutable-byte cache; one budget across retained, leased and fill bytes.

Use one instance for package metadata, member/image reads and compressed look-
ahead. Decoders reserve their temporary output here too. Keys are server-owned
exact receipt/range/representation tuples, never account overlays or credentials.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import AsyncIterator, Awaitable, Callable, Hashable
from contextlib import AbstractAsyncContextManager, asynccontextmanager, contextmanager
from dataclasses import dataclass
from functools import partial
from itertools import chain
import traceback
from typing import cast

from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import drain_task

_MAX_BATCH_BYTES = 128 * 1024


def _discard_failure_frames(error: BaseException) -> None:
    # Only called after the physical loader has drained. Hidden exception chains
    # can otherwise keep a worker's builder/result alive after its charge retires.
    pending, seen = [error], set()
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        traceback.clear_frames(current.__traceback__)
        for chained in (current.__cause__, current.__context__):
            if chained is not None:
                pending.append(chained)


@dataclass
class _Entry:
    key: Hashable
    size: int
    speculative: bool
    charge: int
    # Generated outputs know only their admission cap until the builder settles.
    maximum: int | None = None
    users: int = 0
    data: bytes | None = None
    task: asyncio.Task | None = None
    retained: bool = False
    released: bool = False
    # A borrow_range entry represents ONE physical GET, including any gaps.
    span: tuple[Hashable, int, int] | None = None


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
        # Keep each physical entry discoverable until IO drains, even after a
        # canceled last consumer detaches its key to allow an exact retry.
        self._tasks: dict[asyncio.Task, _Entry] = {}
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
        # Completion-only tasks and retired entry/frame references must not keep
        # the parent allocation alive after its memory allowance becomes reusable.
        entry.data = None
        entry.task = None
        self._used -= entry.charge
        entry.charge = 0
        if entry.retained:
            self._retained -= entry.size
            entry.retained = False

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
    ) -> None:
        # The entry, not the Task result, owns the only completed buffer.
        payload = None
        try:
            payload = await loader()
            if not isinstance(payload, bytes):
                raise StorageError("storage.integrity_failed")
            size = len(payload)
            if (entry.maximum is None and size != entry.size) or (
                entry.maximum is not None and size > entry.maximum
            ):
                raise StorageError("storage.integrity_failed")
            entry.size = size
            entry.data = payload
            if (
                not self._closed
                and entry.users > 0
                and self._retained + entry.size <= self._retain
                and sum(e.retained for e in self._entries.values()) < self._max_entries
            ):
                entry.retained = True
                self._retained += entry.size
        finally:
            payload = None
            loader = None

    def _done(self, entry: _Entry, task: asyncio.Task, speculative_fill: bool) -> None:
        # A task canceled before its coroutine starts still owns a reservation.
        try:
            failure = task.exception()
        except asyncio.CancelledError as exc:
            failure = exc
        if failure is not None:
            _discard_failure_frames(failure)
        self._tasks.pop(task, None)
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

    def _fits(self, size: int, *, speculative: bool = False) -> bool:
        return (
            self._used + 2 * size <= self._total
            and self._fills < self._max_fills
            and (
                not speculative
                or (
                    self._speculative < self._max_speculative
                    and self._speculative_bytes + size <= self._max_speculative_bytes
                )
            )
        )

    def _start(self, entry: _Entry, loader: Callable[[], Awaitable[bytes]]) -> None:
        self._entries[entry.key] = entry
        self._used += entry.charge
        self._fills += 1
        speculative = entry.speculative
        if speculative:
            self._speculative += 1
            self._speculative_bytes += entry.size
        entry.task = asyncio.create_task(self._fill(entry, loader))
        self._tasks[entry.task] = entry
        entry.task.add_done_callback(lambda task: self._done(entry, task, speculative))

    def _hold(self, entry: _Entry) -> None:
        self._entries.move_to_end(entry.key)
        entry.users += 1
        self._users += 1
        self._idle.clear()

    async def _leave(self, entry: _Entry) -> None:
        entry.users -= 1
        try:
            if entry.users == 0 and not entry.retained:
                if entry.task.done():
                    self._release(entry)
                else:
                    if self._entries.get(entry.key) is entry:
                        del self._entries[entry.key]
                    task = entry.task
                    task.cancel()
                    # The last consumer keeps its enclosing object/file lease
                    # until physical IO drains, even under repeated cancellation.
                    try:
                        await drain_task(task)
                    except (asyncio.CancelledError, Exception) as exc:
                        _discard_failure_frames(exc)
                    finally:
                        task = None
                        self._release(entry)
        finally:
            self._users -= 1
            if self._users == 0:
                self._idle.set()

    def read(
        self,
        key: Hashable,
        size: int,
        loader: Callable[[], Awaitable[bytes]],
        *,
        speculative: bool = False,
    ) -> AbstractAsyncContextManager[bytes | None]:
        return self._read(key, size, loader, speculative=speculative)

    def build(
        self,
        key: Hashable,
        maximum: int,
        loader: Callable[[], Awaitable[bytes]],
    ) -> AbstractAsyncContextManager[bytes]:
        """Lease a shared immutable output whose exact size is not yet known.

        Admission reserves twice maximum for output/builder bytes, then shrinks
        to the actual size only after the loader settles. The loader must own
        separate decoder/projection workspace reservations INSIDE its lifetime
        and drain physical work on cancellation. Consume the result under this
        lease; no model or decoded workspace belongs in the retained cache.
        """
        # Generated fills are always foreground: they never yield a skipped None.
        return cast(
            AbstractAsyncContextManager[bytes],
            self._read(key, maximum, loader, maximum=maximum),
        )

    @asynccontextmanager
    async def _read(
        self,
        key: Hashable,
        size: int,
        loader: Callable[[], Awaitable[bytes]],
        *,
        speculative: bool = False,
        maximum: int | None = None,
    ) -> AsyncIterator[bytes | None]:
        if self._closed:
            raise StorageError("storage.closed")
        if type(size) is not int or size < 0:
            raise StorageError("storage.invalid_request")
        entry = self._entries.get(key)
        if entry is not None and (
            entry.maximum != maximum or (maximum is None and entry.size != size)
        ):
            raise StorageError("storage.invalid_reference")
        if entry is None:
            if not speculative:
                self._evict_idle(2 * size)
            if not self._fits(size, speculative=speculative):
                if speculative:
                    yield None
                    return
                raise StorageError("storage.busy", retryable=True)
            entry = _Entry(
                key=key,
                size=size,
                speculative=speculative,
                charge=2 * size,
                maximum=maximum,
            )
            self._start(entry, loader)
        loader = None
        self._hold(entry)
        try:
            await asyncio.shield(entry.task)
            # Generic exact look-ahead can become ordinary retained demand. A
            # widened physical parent stays optional, including while borrowed.
            if not speculative and entry.span is None:
                entry.speculative = False
            payload = entry.data
            yield payload
        finally:
            payload = None
            await self._leave(entry)

    @staticmethod
    def _span(entry: _Entry) -> tuple[Hashable, int, int] | None:
        if entry.maximum is not None:
            return None
        if entry.span is not None:
            return entry.span
        # Ordinary read((receipt, start, end), size, ...) remains joinable. Do not
        # interpret arbitrary representation keys or inconsistent sizes as spans.
        key = entry.key
        if isinstance(key, tuple) and len(key) == 3:
            _, start, end = key
            if (
                type(start) is int
                and type(end) is int
                and 0 <= start <= end
                and end - start + 1 == entry.size
            ):
                return key
        return None

    def _find_range(self, receipt: Hashable, start: int, end: int) -> _Entry | None:
        exact = self._entries.get((receipt, start, end))
        if exact is not None and (
            exact.maximum is not None or exact.size != end - start + 1
        ):
            raise StorageError("storage.invalid_reference")
        best = None
        for entry in self._entries.values():
            span = self._span(entry)
            if (
                span is not None
                and span[0] == receipt
                and span[1] <= start <= end <= span[2]
                and (entry.data is not None or not entry.task.done())
                and (
                    best is None
                    or (entry.data is None, entry.size) < (best.data is None, best.size)
                )
            ):
                best = entry
        return best

    def _can_expand(self, receipt: Hashable, start: int, end: int) -> bool:
        size = end - start + 1
        # Include pending fills in retention-room checks, not only completed
        # entries. Optional widening must not evict to acquire bytes or a slot.
        if (
            # Even a non-range (generated) entry must not lose its key/owner to
            # optional expansion. Fall back to the already-admissible exact GET.
            (receipt, start, end) in self._entries
            or not self._fits(size, speculative=True)
            or len(self._entries) >= self._max_entries
            or sum(e.size for e in self._entries.values()) + size > self._retain
        ):
            return False
        # Detached, canceling tasks still represent active physical GETs. They
        # cannot be joined, but must also veto overlapping optional expansion.
        for entry in chain(self._entries.values(), self._tasks.values()):
            span = self._span(entry)
            if (
                span is not None
                and span[0] == receipt
                and span[1] <= end
                and start <= span[2]
            ):
                return False
        return True

    @asynccontextmanager
    async def borrow_range(
        self,
        receipt: Hashable,
        start: int,
        end: int,
        loader: Callable[[int, int], Awaitable[bytes]],
        *,
        batch_end: int | None = None,
    ) -> AsyncIterator[memoryview]:
        """Lease a readonly inclusive subrange of one immutable physical GET.

        The caller alone proposes batch_end; this primitive knows no members,
        navigation or authorization. Hits ignore expansion. On misses, optional
        widening is capped at 128 KiB including gaps, never stitches overlapping
        spans, and falls back to ordinary bounded foreground admission on refusal.
        The yielded view is invalidated on exit; consumers must drain work using
        it before leaving this context, and must not retain derived views.
        """
        if self._closed:
            raise StorageError("storage.closed")
        if (
            type(start) is not int
            or type(end) is not int
            or not 0 <= start <= end
            or (
                batch_end is not None
                and (type(batch_end) is not int or batch_end < end)
            )
        ):
            raise StorageError("storage.invalid_range")
        entry = self._find_range(receipt, start, end)
        if entry is None:
            size = end - start + 1
            # Perform ONLY the mandatory admission's eviction preparation. Extra
            # optional bytes may use spare capacity, never trigger extra eviction.
            self._evict_idle(2 * size)
            if not self._fits(size):
                raise StorageError("storage.busy", retryable=True)
            expanded_end = (
                min(batch_end, start + _MAX_BATCH_BYTES - 1)
                if batch_end is not None
                else end
            )
            optional = expanded_end > end and self._can_expand(
                receipt, start, expanded_end
            )
            physical_end = expanded_end if optional else end
            size = physical_end - start + 1
            key = (receipt, start, physical_end)
            entry = _Entry(
                key=key,
                size=size,
                speculative=optional,
                charge=2 * size,
                span=key,
            )
            self._start(entry, partial(loader, start, physical_end))
        loader = None
        self._hold(entry)
        view = None
        try:
            await asyncio.shield(entry.task)
            if entry.span is None:
                entry.speculative = False
            offset = start - self._span(entry)[1]
            with memoryview(entry.data) as parent:
                view = parent[offset : offset + end - start + 1]
            yield view
        finally:
            # A live view itself owns the parent bytes. Retire it BEFORE users,
            # retention or charge, including when the consumer raises/cancels.
            if view is not None:
                view.release()
                view = None
            await self._leave(entry)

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
