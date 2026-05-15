import asyncio
import copy
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Literal


CacheState = Literal["fresh", "stale", "miss"]


@dataclass
class _SwrEntry:
    value: Any
    fresh_until: float
    stale_until: float


class SwrCache:
    """Small in-memory stale-while-revalidate cache."""

    def __init__(self, *, time_fn: Callable[[], float] | None = None) -> None:
        self._time = time_fn or time.time
        self._store: dict[str, _SwrEntry] = {}
        self._refresh_tasks: dict[str, asyncio.Task[Any]] = {}
        self._lock = asyncio.Lock()

    async def get(self, key: str) -> tuple[Any | None, CacheState]:
        now = self._time()
        async with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return None, "miss"
            if entry.stale_until <= now:
                self._store.pop(key, None)
                return None, "miss"
            state: CacheState = "fresh" if entry.fresh_until > now else "stale"
            return copy.deepcopy(entry.value), state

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
        entry = _SwrEntry(
            value=copy.deepcopy(value),
            fresh_until=now + fresh_ttl,
            stale_until=now + stale_ttl,
        )
        async with self._lock:
            self._store[key] = entry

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
        return copy.deepcopy(await task)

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
            task.add_done_callback(lambda done_task: self._clear_refresh_task(key, done_task))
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
        return copy.deepcopy(value)


swr_cache = SwrCache()
