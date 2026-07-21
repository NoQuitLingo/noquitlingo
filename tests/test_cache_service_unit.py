import pytest

from app.services.core import cache_service as cache_service_module
from app.services.core.cache_service import CacheService


@pytest.mark.asyncio
async def test_bump_version_throttled_reuses_version_inside_interval(monkeypatch):
    cache = CacheService()
    now = 1000.0

    monkeypatch.setattr(cache_service_module.time, "time", lambda: now)

    first = await cache.bump_version_throttled("podcast", "u1", min_interval_seconds=45)
    second = await cache.bump_version_throttled(
        "podcast", "u1", min_interval_seconds=45
    )

    assert first == 1
    assert second == 1
    assert await cache.get_version("podcast", "u1") == 1


@pytest.mark.asyncio
async def test_bump_version_throttled_bumps_after_interval(monkeypatch):
    cache = CacheService()
    now = 1000.0

    monkeypatch.setattr(cache_service_module.time, "time", lambda: now)
    assert (
        await cache.bump_version_throttled("podcast", "u1", min_interval_seconds=45)
        == 1
    )

    now += 46.0
    assert (
        await cache.bump_version_throttled("podcast", "u1", min_interval_seconds=45)
        == 2
    )
    assert await cache.get_version("podcast", "u1") == 2


@pytest.mark.asyncio
async def test_cache_service_reports_bounded_store_stats():
    cache = CacheService(max_entries=3, max_bytes=10_000)

    await cache.set(
        cache.namespaced("learning", "highlight-state", "u", "1"),
        {"words": ["alpha", "beta"]},
        ttl_seconds=60,
    )
    assert await cache.get(cache.namespaced("missing")) is None

    stats = await cache.stats()

    assert stats["backend"] == "memory"
    assert stats["entries"] == 1
    assert 0 < stats["estimated_bytes"] <= stats["max_bytes"]
    assert stats["max_entries"] == 3
    assert stats["hits"] == 0
    assert stats["misses"] == 1
    assert stats["namespaces"]["learning:highlight-state"]["entries"] == 1


@pytest.mark.asyncio
async def test_cache_service_prunes_only_old_version_entries(monkeypatch):
    cache = CacheService()
    now = 1000.0
    monkeypatch.setattr(cache_service_module.time, "time", lambda: now)
    await cache.bump_version("content", "old-user")

    now += 24 * 60 * 60 - 1
    await cache.bump_version("content", "recent-user")
    assert await cache.prune_version_store() == 0

    now += 2
    assert await cache.prune_version_store() == 1
    assert await cache.get_version("content", "old-user") == 0
    assert await cache.get_version("content", "recent-user") == 1
