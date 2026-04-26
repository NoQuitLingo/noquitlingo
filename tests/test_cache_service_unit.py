import pytest

from app.services.core import cache_service as cache_service_module
from app.services.core.cache_service import CacheService


@pytest.mark.asyncio
async def test_bump_version_throttled_reuses_version_inside_interval(monkeypatch):
    cache = CacheService()
    now = 1000.0

    monkeypatch.setattr(cache_service_module.time, "time", lambda: now)

    first = await cache.bump_version_throttled(
        "podcast", "u1", min_interval_seconds=45
    )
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
    assert await cache.bump_version_throttled(
        "podcast", "u1", min_interval_seconds=45
    ) == 1

    now += 46.0
    assert await cache.bump_version_throttled(
        "podcast", "u1", min_interval_seconds=45
    ) == 2
    assert await cache.get_version("podcast", "u1") == 2
