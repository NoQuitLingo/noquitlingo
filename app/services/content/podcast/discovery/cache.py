from __future__ import annotations

import asyncio
import hashlib
import json
from dataclasses import dataclass
from typing import Awaitable, Callable, Generic, TypeVar

from app.services.core.bounded_memory_cache import BoundedMemoryCache


T = TypeVar("T")


@dataclass(frozen=True, slots=True)
class DiscoveryCacheLoad(Generic[T]):
    value: T
    ttl_seconds: float | None


@dataclass(frozen=True, slots=True)
class DiscoveryCacheResult(Generic[T]):
    value: T
    cache_hit: bool


@dataclass(slots=True)
class _DiscoveryCacheInFlight:
    task: asyncio.Task[DiscoveryCacheLoad[object]]
    waiters: int = 0


def build_discovery_cache_key(provider: str, operation: str, payload: object) -> str:
    serialized = json.dumps(
        payload,
        ensure_ascii=True,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    digest = hashlib.sha256(serialized.encode("utf-8")).hexdigest()
    return f"podcast-discovery:{provider}:{operation}:{digest}"


class DiscoveryResponseCache:
    """Cache-Control-bounded memory cache with request-level single-flight."""

    def __init__(self, *, max_entries: int = 128, max_bytes: int = 8 * 1024 * 1024):
        self._cache = BoundedMemoryCache(
            max_entries=max_entries,
            max_bytes=max_bytes,
        )
        self._inflight: dict[str, _DiscoveryCacheInFlight] = {}
        self._lock = asyncio.Lock()

    async def get_or_load(
        self,
        key: str,
        loader: Callable[[], Awaitable[DiscoveryCacheLoad[T]]],
    ) -> DiscoveryCacheResult[T]:
        cached = await self._cache.get(key)
        if cached is not None:
            return DiscoveryCacheResult(value=cached, cache_hit=True)

        async with self._lock:
            flight = self._inflight.get(key)
            if flight is None:
                task = asyncio.create_task(loader())  # type: ignore[arg-type]
                flight = _DiscoveryCacheInFlight(task=task)
                self._inflight[key] = flight
                task.add_done_callback(
                    lambda _completed,
                    cache_key=key,
                    cache_flight=flight: asyncio.create_task(
                        self._remove_inflight(cache_key, cache_flight)
                    )
                )
            flight.waiters += 1

        try:
            loaded = await asyncio.shield(flight.task)
            if loaded.ttl_seconds is not None and loaded.ttl_seconds > 0:
                await self._cache.set(
                    key,
                    loaded.value,
                    ttl_seconds=loaded.ttl_seconds,
                )
            return DiscoveryCacheResult(  # type: ignore[arg-type]
                value=loaded.value,
                cache_hit=False,
            )
        finally:
            await self._release_inflight(key, flight)

    async def _release_inflight(
        self,
        key: str,
        flight: _DiscoveryCacheInFlight,
    ) -> None:
        async with self._lock:
            if self._inflight.get(key) is not flight:
                return
            flight.waiters -= 1
            if flight.waiters > 0:
                return
            self._inflight.pop(key, None)
            # A total request deadline may cancel the last waiter while the
            # shielded loader is still sleeping or doing network I/O. Stop
            # that shared task so it cannot outlive the request budget.
            if not flight.task.done():
                flight.task.cancel()

    async def _remove_inflight(
        self,
        key: str,
        flight: _DiscoveryCacheInFlight,
    ) -> None:
        async with self._lock:
            if (
                self._inflight.get(key) is flight
                and flight.waiters == 0
                and flight.task.done()
            ):
                self._inflight.pop(key, None)

    async def stats(self) -> dict:
        stats = await self._cache.stats()
        async with self._lock:
            stats["inflight"] = len(self._inflight)
        return stats
