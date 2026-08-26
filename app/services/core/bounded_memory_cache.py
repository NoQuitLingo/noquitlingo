import asyncio
import copy
import sys
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class CacheWriteResult:
    stored: bool
    size_bytes: int
    evicted_entries: int


@dataclass
class _CacheEntry:
    value: Any
    expires_at: float
    size_bytes: int
    namespace: str


def estimate_deep_size(value: Any) -> int:
    seen: set[int] = set()

    def visit(item: Any) -> int:
        identity = id(item)
        if identity in seen:
            return 0
        seen.add(identity)

        size = sys.getsizeof(item)
        if isinstance(item, dict):
            return size + sum(visit(key) + visit(child) for key, child in item.items())
        if isinstance(item, (list, tuple, set, frozenset, deque)):
            return size + sum(visit(child) for child in item)
        if hasattr(item, "__dict__"):
            return size + visit(vars(item))
        return size

    return max(visit(value), 1)


def _default_namespace(key: str) -> str:
    parts = key.split(":")
    if len(parts) >= 3:
        return ":".join(parts[1:3])
    return parts[0] if parts and parts[0] else "<empty>"


class BoundedMemoryCache:
    """Process-local TTL/LRU store bounded by both entry count and bytes."""

    def __init__(
        self,
        *,
        max_entries: int,
        max_bytes: int,
        time_fn: Callable[[], float] | None = None,
        size_fn: Callable[[Any], int] | None = None,
        namespace_fn: Callable[[str], str] | None = None,
    ) -> None:
        self._max_entries = max(int(max_entries), 1)
        self._max_bytes = max(int(max_bytes), 1)
        self._time = time_fn or time.time
        self._size = size_fn or estimate_deep_size
        self._namespace = namespace_fn or _default_namespace
        self._entries: OrderedDict[str, _CacheEntry] = OrderedDict()
        self._estimated_bytes = 0
        self._lock = asyncio.Lock()
        self._write_lock = asyncio.Lock()

        self._hits = 0
        self._misses = 0
        self._sets = 0
        self._deletes = 0
        self._expired_evictions = 0
        self._capacity_evictions = 0
        self._oversize_rejections = 0

    async def get(self, key: str) -> Any | None:
        now = self._time()
        async with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                self._misses += 1
                return None
            if entry.expires_at <= now:
                self._remove_locked(key)
                self._expired_evictions += 1
                self._misses += 1
                return None
            self._entries.move_to_end(key)
            self._hits += 1
            value = entry.value
        return await asyncio.to_thread(copy.deepcopy, value)

    async def set(
        self,
        key: str,
        value: Any,
        *,
        ttl_seconds: int | float,
    ) -> CacheWriteResult:
        # Serialize the expensive copy phase so concurrent writes cannot multiply
        # large temporary allocations outside the retained-byte budget.
        async with self._write_lock:
            stored_value, size_bytes = await asyncio.to_thread(
                self._clone_if_within_budget, value
            )
            now = self._time()
            expires_at = now + max(float(ttl_seconds), 0.001)

            async with self._lock:
                self._sets += 1
                self._remove_locked(key)
                self._evict_expired_locked(now)

                if size_bytes > self._max_bytes:
                    self._oversize_rejections += 1
                    return CacheWriteResult(
                        stored=False,
                        size_bytes=size_bytes,
                        evicted_entries=0,
                    )

                evicted_entries = 0
                while self._entries and (
                    len(self._entries) >= self._max_entries
                    or self._estimated_bytes + size_bytes > self._max_bytes
                ):
                    _, removed = self._entries.popitem(last=False)
                    self._estimated_bytes -= removed.size_bytes
                    self._capacity_evictions += 1
                    evicted_entries += 1

                self._entries[key] = _CacheEntry(
                    value=stored_value,
                    expires_at=expires_at,
                    size_bytes=size_bytes,
                    namespace=self._namespace(key),
                )
                self._estimated_bytes += size_bytes
                return CacheWriteResult(
                    stored=True,
                    size_bytes=size_bytes,
                    evicted_entries=evicted_entries,
                )

    async def delete(self, key: str) -> bool:
        async with self._lock:
            removed = self._remove_locked(key)
            if removed:
                self._deletes += 1
            return removed

    async def evict_expired(self) -> int:
        async with self._lock:
            return self._evict_expired_locked(self._time())

    async def keys(self) -> list[str]:
        async with self._lock:
            return list(self._entries)

    async def stats(self) -> dict[str, Any]:
        now = self._time()
        async with self._lock:
            namespaces: dict[str, dict[str, int]] = {}
            largest_entries: list[dict[str, int | str]] = []
            for entry in self._entries.values():
                namespace_stats = namespaces.setdefault(
                    entry.namespace,
                    {"entries": 0, "estimated_bytes": 0},
                )
                namespace_stats["entries"] += 1
                namespace_stats["estimated_bytes"] += entry.size_bytes
                largest_entries.append(
                    {
                        "namespace": entry.namespace,
                        "estimated_bytes": entry.size_bytes,
                        "ttl_remaining_seconds": max(int(entry.expires_at - now), 0),
                    }
                )

            largest_entries.sort(
                key=lambda entry: int(entry["estimated_bytes"]), reverse=True
            )
            return {
                "entries": len(self._entries),
                "estimated_bytes": self._estimated_bytes,
                "max_entries": self._max_entries,
                "max_bytes": self._max_bytes,
                "hits": self._hits,
                "misses": self._misses,
                "sets": self._sets,
                "deletes": self._deletes,
                "expired_evictions": self._expired_evictions,
                "capacity_evictions": self._capacity_evictions,
                "oversize_rejections": self._oversize_rejections,
                "namespaces": dict(sorted(namespaces.items())),
                "largest_entries": largest_entries[:5],
            }

    def _clone_if_within_budget(self, value: Any) -> tuple[Any | None, int]:
        size_bytes = max(int(self._size(value)), 1)
        if size_bytes > self._max_bytes:
            return None, size_bytes
        return copy.deepcopy(value), size_bytes

    def _remove_locked(self, key: str) -> bool:
        entry = self._entries.pop(key, None)
        if entry is None:
            return False
        self._estimated_bytes -= entry.size_bytes
        return True

    def _evict_expired_locked(self, now: float) -> int:
        expired_keys = [
            key for key, entry in self._entries.items() if entry.expires_at <= now
        ]
        for key in expired_keys:
            self._remove_locked(key)
        self._expired_evictions += len(expired_keys)
        return len(expired_keys)
