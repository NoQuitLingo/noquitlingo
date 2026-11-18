"""Share one EPUB maintenance worker slot per backend event loop."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from weakref import WeakValueDictionary

_slots: WeakValueDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
    WeakValueDictionary()
)


@asynccontextmanager
async def epub_worker_slot():
    # Indexing and sidecar backfill may run concurrently at startup. Two workers
    # each below 768 MiB can still exhaust a 2 GiB host beside App/PostgreSQL.
    # Keep waiting cancellable and do not hold any application DB session here.
    loop = asyncio.get_running_loop()
    lock = _slots.setdefault(loop, asyncio.Lock())
    async with lock:
        yield
