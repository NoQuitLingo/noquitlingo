import pytest

from app.services.core.bounded_memory_cache import BoundedMemoryCache


def _size_of(value):
    return int(value["size"])


@pytest.mark.asyncio
async def test_bounded_cache_evicts_lru_entries_to_fit_byte_budget():
    now = 100.0
    cache = BoundedMemoryCache(
        max_entries=10,
        max_bytes=10,
        time_fn=lambda: now,
        size_fn=_size_of,
    )

    await cache.set("v1:content:first:1", {"size": 6}, ttl_seconds=60)
    await cache.set("v1:content:second:1", {"size": 4}, ttl_seconds=60)
    assert await cache.get("v1:content:first:1") == {"size": 6}

    await cache.set("v1:review:queue:1", {"size": 4}, ttl_seconds=60)

    assert await cache.get("v1:content:first:1") == {"size": 6}
    assert await cache.get("v1:content:second:1") is None
    assert await cache.get("v1:review:queue:1") == {"size": 4}

    stats = await cache.stats()
    assert stats["entries"] == 2
    assert stats["estimated_bytes"] == 10
    assert stats["capacity_evictions"] == 1
    assert stats["namespaces"] == {
        "content:first": {"entries": 1, "estimated_bytes": 6},
        "review:queue": {"entries": 1, "estimated_bytes": 4},
    }


@pytest.mark.asyncio
async def test_bounded_cache_rejects_oversized_values_and_removes_old_value():
    cache = BoundedMemoryCache(
        max_entries=10,
        max_bytes=10,
        size_fn=_size_of,
    )
    key = "v1:content:bundle:1"
    await cache.set(key, {"size": 5}, ttl_seconds=60)

    result = await cache.set(key, {"size": 11}, ttl_seconds=60)

    assert result.stored is False
    assert result.size_bytes == 11
    assert await cache.get(key) is None
    stats = await cache.stats()
    assert stats["oversize_rejections"] == 1
    assert stats["entries"] == 0


@pytest.mark.asyncio
async def test_bounded_cache_rejects_oversized_value_before_deepcopy():
    class CopyMustNotRun:
        def __deepcopy__(self, memo):
            raise AssertionError("oversized values must not be copied")

    cache = BoundedMemoryCache(
        max_entries=2,
        max_bytes=100,
        size_fn=lambda _value: 101,
    )

    result = await cache.set("v1:test:oversize", CopyMustNotRun(), ttl_seconds=30)

    assert result.stored is False
    assert result.size_bytes == 101


@pytest.mark.asyncio
async def test_bounded_cache_sweeps_expired_entries_without_key_access():
    now = 100.0
    cache = BoundedMemoryCache(
        max_entries=10,
        max_bytes=100,
        time_fn=lambda: now,
        size_fn=_size_of,
    )
    await cache.set("v1:content:short:1", {"size": 5}, ttl_seconds=5)
    await cache.set("v1:content:long:1", {"size": 7}, ttl_seconds=30)

    now = 106.0
    assert await cache.evict_expired() == 1

    stats = await cache.stats()
    assert stats["entries"] == 1
    assert stats["estimated_bytes"] == 7
    assert stats["expired_evictions"] == 1


@pytest.mark.asyncio
async def test_bounded_cache_returns_independent_values():
    cache = BoundedMemoryCache(max_entries=10, max_bytes=10_000)
    await cache.set("v1:test:copy:1", {"items": [1]}, ttl_seconds=60)

    value = await cache.get("v1:test:copy:1")
    value["items"].append(2)

    assert await cache.get("v1:test:copy:1") == {"items": [1]}
