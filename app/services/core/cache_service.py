import asyncio
import copy
import time
from typing import Any, Optional

from app.config import settings
from app.services.core.log_collector import (
    LogCategory,
    LogLevel,
    LogSource,
    log_collector,
)


class CacheService:
    def __init__(self, max_entries: int = 2000) -> None:
        self._backend = (settings.CACHE_BACKEND or "memory").strip().lower()
        self._prefix = (settings.CACHE_KEY_PREFIX or "v1").strip() or "v1"
        self._default_ttl = max(int(settings.CACHE_DEFAULT_TTL_SECONDS or 120), 1)
        self._max_entries = max(int(max_entries), 100)
        self._memory_store: dict[str, tuple[float, Any]] = {}
        self._version_store: dict[str, int] = {}
        self._version_bump_times: dict[str, float] = {}
        self._lock = asyncio.Lock()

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
        now = time.time()
        async with self._lock:
            entry = self._memory_store.get(key)
            if not entry:
                return None
            expires_at, value = entry
            if expires_at <= now:
                self._memory_store.pop(key, None)
                return None
            return copy.deepcopy(value)

    async def set(
        self, key: str, value: Any, ttl_seconds: Optional[int] = None
    ) -> None:
        ttl = max(int(ttl_seconds or self._default_ttl), 1)
        expires_at = time.time() + ttl
        async with self._lock:
            if key not in self._memory_store:
                self._evict_if_full()
            self._memory_store[key] = (expires_at, copy.deepcopy(value))

    async def delete(self, key: str) -> None:
        async with self._lock:
            self._memory_store.pop(key, None)

    def _evict_if_full(self) -> None:
        if len(self._memory_store) < self._max_entries:
            return
        now = time.time()
        for k, (expires_at, _) in self._memory_store.items():
            if expires_at <= now:
                self._memory_store.pop(k, None)
                return
        oldest_key, _ = min(
            self._memory_store.items(), key=lambda item: item[1][0]
        )
        self._memory_store.pop(oldest_key, None)

    async def evict_expired(self) -> int:
        now = time.time()
        removed = 0
        async with self._lock:
            for key, (expires_at, _) in list(self._memory_store.items()):
                if expires_at <= now:
                    self._memory_store.pop(key, None)
                    removed += 1
        return removed

    async def prune_version_store(self) -> int:
        active_domains: set[tuple[str, str]] = set()
        async with self._lock:
            for key in self._memory_store:
                parts = key.split(":")
                if len(parts) >= 4 and parts[0] == "v1":
                    active_domains.add((parts[1], parts[2]))

            removed = 0
            for version_key in list(self._version_store.keys()):
                ver_parts = version_key.split(":")
                if len(ver_parts) >= 5 and ver_parts[0] == "v1":
                    domain = ver_parts[2]
                    user_part = ver_parts[4] if len(ver_parts) > 4 else ""
                    if (domain, user_part) not in active_domains:
                        self._version_store.pop(version_key, None)
                        self._version_bump_times.pop(version_key, None)
                        removed += 1
        return removed

    async def get_version(self, domain: str, user_id: str) -> int:
        key = self.namespaced("ver", domain, "u", user_id)
        async with self._lock:
            return self._version_store.get(key, 0)

    async def bump_version(self, domain: str, user_id: str) -> int:
        key = self.namespaced("ver", domain, "u", user_id)
        async with self._lock:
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
        async with self._lock:
            current = self._version_store.get(key, 0)
            last_bumped_at = self._version_bump_times.get(key)
            if last_bumped_at is not None and now - last_bumped_at < min_interval:
                return current

            current += 1
            self._version_store[key] = current
            self._version_bump_times[key] = now
            return current


cache_service = CacheService()
