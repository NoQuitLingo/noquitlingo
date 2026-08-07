import asyncio

import pytest

from app.services.content.podcast.directory.cache import (
    DirectoryCacheLoad,
    DirectoryResponseCache,
    build_directory_cache_key,
)


def test_directory_cache_key_is_stable_and_does_not_contain_query_text():
    first = build_directory_cache_key(
        "podcast_index",
        "search",
        {"params": {"q": "private search"}, "limit": 20},
    )
    second = build_directory_cache_key(
        "podcast_index",
        "search",
        {"limit": 20, "params": {"q": "private search"}},
    )

    assert first == second
    assert "private search" not in first
    assert first.startswith("podcast-directory:podcast_index:search:")


async def _drain_callbacks():
    # DirectoryResponseCache removes completed single-flight tasks through a
    # scheduled callback rather than while holding the waiter lock.
    await asyncio.sleep(0)
    await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_directory_cache_single_flight_and_ttl(monkeypatch):
    cache = DirectoryResponseCache(max_entries=4, max_bytes=10_000)
    now = 100.0
    monkeypatch.setattr(cache._cache, "_time", lambda: now)
    calls = 0
    started = asyncio.Event()
    release = asyncio.Event()

    async def loader():
        nonlocal calls
        calls += 1
        started.set()
        await release.wait()
        return DirectoryCacheLoad(value={"count": calls}, ttl_seconds=10)

    first = asyncio.create_task(cache.get_or_load("key", loader))
    await started.wait()
    second = asyncio.create_task(cache.get_or_load("key", loader))
    release.set()
    first_result, second_result = await asyncio.gather(first, second)

    assert calls == 1
    assert first_result.cache_hit is False
    assert second_result.cache_hit is False
    assert first_result.value == {"count": 1}

    cached = await cache.get_or_load(
        "key",
        lambda: (_ for _ in ()).throw(AssertionError("cache should be used")),
    )
    assert cached.cache_hit is True
    assert cached.value == {"count": 1}

    now = 111.0
    expired = await cache.get_or_load(
        "key",
        lambda: asyncio.sleep(
            0,
            result=DirectoryCacheLoad(value={"count": 2}, ttl_seconds=None),
        ),
    )
    assert expired.cache_hit is False
    assert expired.value == {"count": 2}


@pytest.mark.asyncio
async def test_directory_cache_cancels_loader_when_last_waiter_is_cancelled():
    cache = DirectoryResponseCache()
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def loader():
        started.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    waiter = asyncio.create_task(cache.get_or_load("cancelled", loader))
    await started.wait()

    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter

    await asyncio.wait_for(cancelled.wait(), timeout=1)
    await _drain_callbacks()
    assert (await cache.stats())["inflight"] == 0


@pytest.mark.asyncio
async def test_directory_cache_does_not_store_uncacheable_responses():
    cache = DirectoryResponseCache()
    calls = 0

    async def loader():
        nonlocal calls
        calls += 1
        return DirectoryCacheLoad(value=[calls], ttl_seconds=None)

    first = await cache.get_or_load("uncacheable", loader)
    await _drain_callbacks()
    second = await cache.get_or_load("uncacheable", loader)

    assert first.cache_hit is False
    assert second.cache_hit is False
    assert calls == 2


@pytest.mark.asyncio
async def test_directory_cache_is_bounded_by_entries():
    cache = DirectoryResponseCache(max_entries=1, max_bytes=10_000)
    calls = 0

    async def load(value):
        nonlocal calls
        calls += 1
        return DirectoryCacheLoad(value=value, ttl_seconds=60)

    await cache.get_or_load("first", lambda: load("one"))
    await _drain_callbacks()
    await cache.get_or_load("second", lambda: load("two"))
    await _drain_callbacks()
    result = await cache.get_or_load("first", lambda: load("again"))

    assert result.cache_hit is False
    assert result.value == "again"
    assert calls == 3
    stats = await cache.stats()
    assert stats["entries"] == 1
