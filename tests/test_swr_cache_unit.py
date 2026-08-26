import asyncio

import pytest

from app.services.core.swr_cache import SwrCache


@pytest.mark.asyncio
async def test_swr_cache_returns_fresh_without_refresh():
    cache = SwrCache()

    await cache.set("k", {"value": 1}, fresh_seconds=30, stale_seconds=300)
    value, state = await cache.get("k")

    assert value == {"value": 1}
    assert state == "fresh"


@pytest.mark.asyncio
async def test_swr_cache_returns_stale_and_dedupes_refresh(monkeypatch):
    cache = SwrCache(time_fn=lambda: 100.0)
    calls = []
    refresh_started = asyncio.Event()
    finish_refresh = asyncio.Event()
    await cache.set("k", {"value": 1}, fresh_seconds=10, stale_seconds=300)

    monkeypatch.setattr(cache, "_time", lambda: 120.0)

    async def refresh():
        calls.append("refresh")
        refresh_started.set()
        await finish_refresh.wait()
        return {"value": 2}

    first = await cache.get_or_refresh(
        "k", refresh, fresh_seconds=10, stale_seconds=300
    )
    second = await cache.get_or_refresh(
        "k", refresh, fresh_seconds=10, stale_seconds=300
    )

    assert first == {"value": 1}
    assert second == {"value": 1}
    assert await asyncio.wait_for(refresh_started.wait(), timeout=1)
    assert calls == ["refresh"]

    finish_refresh.set()
    await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_swr_cache_miss_waits_for_refresh_and_stores_value():
    cache = SwrCache(time_fn=lambda: 100.0)
    calls = []

    async def refresh():
        calls.append("refresh")
        return {"value": 2}

    value = await cache.get_or_refresh(
        "k", refresh, fresh_seconds=10, stale_seconds=300
    )

    assert value == {"value": 2}
    assert calls == ["refresh"]
    cached, state = await cache.get("k")
    assert cached == {"value": 2}
    assert state == "fresh"


@pytest.mark.asyncio
async def test_swr_cache_refresh_exception_keeps_stale_value(monkeypatch):
    cache = SwrCache(time_fn=lambda: 100.0)
    await cache.set("k", {"value": 1}, fresh_seconds=10, stale_seconds=300)
    monkeypatch.setattr(cache, "_time", lambda: 120.0)

    async def refresh():
        raise RuntimeError("boom")

    value = await cache.get_or_refresh(
        "k", refresh, fresh_seconds=10, stale_seconds=300
    )
    await asyncio.sleep(0)

    assert value == {"value": 1}
    cached, state = await cache.get("k")
    assert cached == {"value": 1}
    assert state == "stale"


@pytest.mark.asyncio
async def test_swr_cache_returns_deep_copies():
    cache = SwrCache()
    await cache.set("k", {"items": [1]}, fresh_seconds=30, stale_seconds=300)

    value, _ = await cache.get("k")
    value["items"].append(2)
    cached, _ = await cache.get("k")

    assert cached == {"items": [1]}


@pytest.mark.asyncio
async def test_swr_cache_evict_expired_removes_all_dead_entries():
    now = 100.0
    cache = SwrCache(time_fn=lambda: now)
    await cache.set("expired", {"value": 1}, fresh_seconds=5, stale_seconds=10)
    await cache.set("live", {"value": 2}, fresh_seconds=20, stale_seconds=30)

    now = 111.0
    removed = await cache.evict_expired()

    assert removed == 1
    assert await cache.get("expired") == (None, "miss")
    assert await cache.get("live") == ({"value": 2}, "fresh")


@pytest.mark.asyncio
async def test_swr_cache_rejects_values_larger_than_byte_budget():
    cache = SwrCache(max_entries=10, max_bytes=1)

    await cache.set(
        "v1:content:summary:1", {"value": "large"}, fresh_seconds=10, stale_seconds=30
    )

    assert await cache.get("v1:content:summary:1") == (None, "miss")
    stats = await cache.stats()
    assert stats["oversize_rejections"] == 1
    assert stats["entries"] == 0
