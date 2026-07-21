import asyncio
import time
from typing import Any, Optional

from app.config import settings
from app.services.core.bounded_memory_cache import BoundedMemoryCache
from app.services.core.log_collector import (
    LogCategory,
    LogLevel,
    LogSource,
    log_collector,
)


_DEFAULT_MAX_ENTRIES = 2000
_DEFAULT_MAX_BYTES = 64 * 1024 * 1024
_VERSION_RETENTION_SECONDS = 24 * 60 * 60


class CacheService:
    def __init__(
        self,
        max_entries: int = _DEFAULT_MAX_ENTRIES,
        max_bytes: int = _DEFAULT_MAX_BYTES,
    ) -> None:
        self._backend = (settings.CACHE_BACKEND or "memory").strip().lower()
        self._prefix = (settings.CACHE_KEY_PREFIX or "v1").strip() or "v1"
        self._default_ttl = max(int(settings.CACHE_DEFAULT_TTL_SECONDS or 120), 1)
        self._store = BoundedMemoryCache(
            max_entries=max_entries,
            max_bytes=max_bytes,
            time_fn=lambda: time.time(),
        )
        self._version_store: dict[str, int] = {}
        self._version_bump_times: dict[str, float] = {}
        self._version_lock = asyncio.Lock()

        if self._backend != "memory":
            log_collector.log(
                f"Unsupported CACHE_BACKEND '{self._backend}', fallback to memory",
                level=LogLevel.WARN,
                category=LogCategory.GENERAL,
                source=LogSource.BACKEND,
            )
            self._backend = "memory"

    def namespaced(self, *parts: str) -> str:
        normalized = [self._prefix]
        for part in parts:
            token = (part or "").strip()
            if token:
                normalized.append(token)
        return ":".join(normalized)

    async def get(self, key: str) -> Optional[Any]:
        return await self._store.get(key)

    async def set(
        self, key: str, value: Any, ttl_seconds: Optional[int] = None
    ) -> None:
        result = await self._store.set(
            key,
            value,
            ttl_seconds=max(int(ttl_seconds or self._default_ttl), 1),
        )
        if not result.stored:
            log_collector.log(
                "Cache entry rejected because it exceeds the byte budget",
                level=LogLevel.WARN,
                category=LogCategory.GENERAL,
                source=LogSource.BACKEND,
                data={
                    "namespace": self._namespace_for_key(key),
                    "entry_bytes": result.size_bytes,
                },
            )

    async def delete(self, key: str) -> None:
        await self._store.delete(key)

    async def evict_expired(self) -> int:
        return await self._store.evict_expired()

    async def stats(self) -> dict[str, Any]:
        stats = await self._store.stats()
        async with self._version_lock:
            version_entries = len(self._version_store)
        return {
            **stats,
            "backend": self._backend,
            "prefix": self._prefix,
            "version_entries": version_entries,
        }

    async def prune_version_store(self) -> int:
        cutoff = time.time() - _VERSION_RETENTION_SECONDS
        removed = 0
        async with self._version_lock:
            for version_key, bumped_at in list(self._version_bump_times.items()):
                if bumped_at > cutoff:
                    continue
                self._version_store.pop(version_key, None)
                self._version_bump_times.pop(version_key, None)
                removed += 1
        return removed

    async def get_version(self, domain: str, user_id: str) -> int:
        key = self.namespaced("ver", domain, "u", user_id)
        async with self._version_lock:
            return self._version_store.get(key, 0)

    async def bump_version(self, domain: str, user_id: str) -> int:
        key = self.namespaced("ver", domain, "u", user_id)
        async with self._version_lock:
            current = self._version_store.get(key, 0) + 1
            self._version_store[key] = current
            self._version_bump_times[key] = time.time()
            return current

    async def bump_version_throttled(
        self, domain: str, user_id: str, min_interval_seconds: int
    ) -> int:
        key = self.namespaced("ver", domain, "u", user_id)
        min_interval = max(int(min_interval_seconds or 1), 1)
        now = time.time()
        async with self._version_lock:
            current = self._version_store.get(key, 0)
            last_bumped_at = self._version_bump_times.get(key)
            if last_bumped_at is not None and now - last_bumped_at < min_interval:
                return current

            current += 1
            self._version_store[key] = current
            self._version_bump_times[key] = now
            return current

    def _namespace_for_key(self, key: str) -> str:
        parts = key.split(":")
        if len(parts) >= 3 and parts[0] == self._prefix:
            return ":".join(parts[1:3])
        return parts[0] if parts else "<empty>"


cache_service = CacheService()
