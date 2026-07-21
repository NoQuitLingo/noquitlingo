import asyncio
import copy
import time
from typing import Any, Awaitable, Callable, Literal

from app.services.core.bounded_memory_cache import BoundedMemoryCache


CacheState = Literal["fresh", "stale", "miss"]
_DEFAULT_MAX_ENTRIES = 500
_DEFAULT_MAX_BYTES = 32 * 1024 * 1024


class SwrCache:
    """Bounded process-local stale-while-revalidate cache."""

    def __init__(
        self,
        *,
        time_fn: Callable[[], float] | None = None,
        max_entries: int = _DEFAULT_MAX_ENTRIES,
        max_bytes: int = _DEFAULT_MAX_BYTES,
    ) -> None:
        self._time = time_fn or time.time
        self._store = BoundedMemoryCache(
            max_entries=max_entries,
            max_bytes=max_bytes,
            time_fn=self._time,
        )
        self._refresh_tasks: dict[str, asyncio.Task[Any]] = {}
        self._lock = asyncio.Lock()

    async def get(self, key: str) -> tuple[Any | None, CacheState]:
        cached = await self._store.get(key)
        if cached is None:
            return None, "miss"
        fresh_until, value = cached
        state: CacheState = "fresh" if fresh_until > self._time() else "stale"
        return value, state

    async def set(
        self,
        key: str,
        value: Any,
        *,
        fresh_seconds: int,
        stale_seconds: int,
    ) -> None:
        now = self._time()
        fresh_ttl = max(int(fresh_seconds), 0)
        stale_ttl = max(int(stale_seconds), fresh_ttl)
        await self._store.set(
            key,
            (now + fresh_ttl, value),
            ttl_seconds=max(stale_ttl, 1),
        )

    async def evict_expired(self) -> int:
        return await self._store.evict_expired()

    async def stats(self) -> dict[str, Any]:
        stats = await self._store.stats()
        async with self._lock:
            refresh_tasks = sum(
                1 for task in self._refresh_tasks.values() if not task.done()
            )
        return {**stats, "refresh_tasks": refresh_tasks}

    async def get_or_refresh(
        self,
        key: str,
        refresh_fn: Callable[[], Awaitable[Any]],
        *,
        fresh_seconds: int,
        stale_seconds: int,
    ) -> Any:
        value, state = await self.get(key)
        if state == "fresh":
            return value
        if state == "stale":
            await self._ensure_refresh_task(
                key,
                refresh_fn,
                fresh_seconds=fresh_seconds,
                stale_seconds=stale_seconds,
            )
            return value

        task = await self._ensure_refresh_task(
            key,
            refresh_fn,
            fresh_seconds=fresh_seconds,
            stale_seconds=stale_seconds,
        )
        return await asyncio.to_thread(copy.deepcopy, await task)

    async def refresh_in_background(
        self,
        key: str,
        refresh_fn: Callable[[], Awaitable[Any]],
        *,
        fresh_seconds: int,
        stale_seconds: int,
    ) -> None:
        await self._ensure_refresh_task(
            key,
            refresh_fn,
            fresh_seconds=fresh_seconds,
            stale_seconds=stale_seconds,
        )

    async def _ensure_refresh_task(
        self,
        key: str,
        refresh_fn: Callable[[], Awaitable[Any]],
        *,
        fresh_seconds: int,
        stale_seconds: int,
    ) -> asyncio.Task[Any]:
        async with self._lock:
            task = self._refresh_tasks.get(key)
            if task is not None and not task.done():
                return task
            task = asyncio.create_task(
                self._refresh_and_store(
                    key,
                    refresh_fn,
                    fresh_seconds=fresh_seconds,
                    stale_seconds=stale_seconds,
                )
            )
            self._refresh_tasks[key] = task
            task.add_done_callback(
                lambda done_task: self._clear_refresh_task(key, done_task)
            )
            return task

    def _clear_refresh_task(self, key: str, done_task: asyncio.Task[Any]) -> None:
        if self._refresh_tasks.get(key) is done_task:
            self._refresh_tasks.pop(key, None)

    async def _refresh_and_store(
        self,
        key: str,
        refresh_fn: Callable[[], Awaitable[Any]],
        *,
        fresh_seconds: int,
        stale_seconds: int,
    ) -> Any:
        try:
            value = await refresh_fn()
        except Exception:
            cached, state = await self.get(key)
            if state == "stale":
                return cached
            raise
        await self.set(
            key,
            value,
            fresh_seconds=fresh_seconds,
            stale_seconds=stale_seconds,
        )
        return await asyncio.to_thread(copy.deepcopy, value)


swr_cache = SwrCache()
