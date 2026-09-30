import asyncio
from threading import Event

import pytest

from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
    fingerprint,
)
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork
from tests.helpers.managed_storage import fake_s3


async def value(payload):
    return payload


@pytest.mark.asyncio
async def test_disabled_or_full_optional_cache_still_serves_bounded_foreground():
    cache = StorageReadCache(total_bytes=12, retained_bytes=4)
    try:
        async with cache.read("one", 4, lambda: value(b"1234")) as first:
            assert first == b"1234"
            async with cache.read("two", 4, lambda: value(b"5678")) as second:
                assert second == b"5678"
                assert cache.used_bytes == 8
            assert cache.used_bytes == 4
        async with cache.read("three", 6, lambda: value(b"abcdef")) as third:
            assert third == b"abcdef"
            assert cache.used_bytes == 6
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()
    disabled = StorageReadCache(total_bytes=8, retained_bytes=0, max_entries=0)
    async with disabled.read("only", 4, lambda: value(b"data")) as result:
        assert result == b"data"
    assert disabled.used_bytes == 0
    await disabled.aclose()


@pytest.mark.asyncio
async def test_shared_fill_survives_independent_waiter_cancellation():
    cache = StorageReadCache(total_bytes=32, retained_bytes=8)
    started, release = asyncio.Event(), asyncio.Event()
    calls = 0

    async def load():
        nonlocal calls
        calls += 1
        started.set()
        await release.wait()
        return b"same"

    async def consume():
        async with cache.read(("receipt", 0, 3), 4, load) as payload:
            return payload

    first = asyncio.create_task(consume())
    await started.wait()
    second = asyncio.create_task(consume())
    await asyncio.sleep(0)
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert not second.done()
    assert cache.used_bytes == 8  # Builder + final buffer during the fill.
    release.set()
    assert await second == b"same"
    assert calls == 1
    assert await consume() == b"same"
    assert calls == 1
    await cache.aclose()
    assert cache.used_bytes == 0


@pytest.mark.asyncio
async def test_speculation_never_evicts_active_or_idle_foreground_data():
    cache = StorageReadCache(total_bytes=8, retained_bytes=4, speculative_bytes=4)
    async with cache.read("foreground", 4, lambda: value(b"keep")):
        async with cache.read(
            "ahead", 4, lambda: value(b"skip"), speculative=True
        ) as ahead:
            assert ahead is None
        with cache.reserve(4):
            with cache.reserve(1, speculative=True) as admitted:
                assert not admitted
        with pytest.raises(StorageError, match="storage.busy"):
            with cache.reserve(5):
                pass
    async with cache.read(
        "ahead", 4, lambda: value(b"skip"), speculative=True
    ) as ahead:
        assert ahead is None
    async with cache.read(
        "foreground", 4, lambda: pytest.fail("evicted foreground")
    ) as payload:
        assert payload == b"keep"
    await cache.aclose()


@pytest.mark.asyncio
async def test_failed_fill_does_not_poison_cache_or_leak_capacity():
    cache = StorageReadCache(total_bytes=8, retained_bytes=4)
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        async with cache.read("unit", 4, lambda: value(b"shorter than expected")):
            pass
    assert cache.used_bytes == 0
    async with cache.read("unit", 4, lambda: value(b"good")) as payload:
        assert payload == b"good"
    await cache.aclose()


@pytest.mark.asyncio
async def test_generic_zero_length_and_arbitrary_keys_keep_exact_read_contract():
    cache = StorageReadCache(total_bytes=16, retained_bytes=8)
    try:
        async with cache.read(
            ("receipt", "representation", 0), 0, lambda: value(b"")
        ) as empty:
            assert empty == b"" and isinstance(empty, bytes)
        async with cache.read(
            ("receipt", "representation", 0), 0, lambda: pytest.fail("miss")
        ) as empty:
            assert empty == b""
        key = ("receipt", 0, 3)
        async with cache.read(key, 4, lambda: value(b"data")) as payload:
            with pytest.raises(StorageError, match="storage.invalid_reference"):
                async with cache.read(key, 3, lambda: pytest.fail("invalid loader")):
                    pass
            async with cache.borrow_range(
                "receipt", 0, 3, lambda *_: pytest.fail("cache miss")
            ) as view:
                assert view == payload and view.obj is payload
        assert payload == b"data"  # Generic bytes remain usable after the lease.
        async with cache.read(("bad", 0, 3), 3, lambda: value(b"bad")):
            with pytest.raises(StorageError, match="storage.invalid_reference"):
                async with cache.borrow_range(
                    "bad", 0, 3, lambda *_: pytest.fail("invalid loader")
                ):
                    pass
    finally:
        await cache.aclose()
    assert payload == b"data" and cache.used_bytes == 0


@pytest.mark.asyncio
async def test_generic_exact_speculation_still_promotes_on_a_foreground_hit():
    cache = StorageReadCache(total_bytes=20, retained_bytes=12)
    calls = []

    async def load(key):
        calls.append(key)
        return b"data"

    try:
        async with cache.read("older", 4, lambda: load("older")):
            pass
        async with cache.read("ahead", 4, lambda: load("ahead"), speculative=True):
            pass
        async with cache.read("ahead", 4, lambda: pytest.fail("cache miss")) as data:
            assert data == b"data"
        with cache.reserve(16):
            # Unlike a widened parent, an ordinary exact speculative read becomes
            # foreground: LRU now evicts the older foreground entry first.
            async with cache.read("ahead", 4, lambda: pytest.fail("demotion lost")):
                pass
        async with cache.read("older", 4, lambda: load("older")):
            pass
        assert calls == ["older", "ahead", "older"]
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_last_canceled_reader_drains_blocking_work_before_release():
    entered, release = Event(), Event()
    cache = StorageReadCache(total_bytes=8, retained_bytes=0)
    async with StorageWork() as work:

        def load():
            entered.set()
            assert release.wait(5)
            return b"data"

        async def consume():
            async with cache.read("only", 4, lambda: work.run(load)):
                pass

        task = asyncio.create_task(consume())
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert cache.used_bytes == 8
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        await cache.aclose()
        assert cache.used_bytes == 0


def test_disk_reservations_include_unwritten_scratch_and_free_space(tmp_path):
    budget = DiskBudget(
        tmp_path, total_bytes=100, min_free_bytes=20, free_bytes=lambda _: 50
    )
    first = budget.reserve(20)
    with pytest.raises(StorageError, match="storage.capacity_exhausted"):
        budget.reserve(11)
    first.mark_written()
    second = budget.reserve(30)
    assert budget.used_bytes == 50
    first.release()
    first.release()
    second.release()
    assert budget.used_bytes == 0


def test_restore_written_intake_needs_no_second_copy_of_free_space(tmp_path):
    budget = DiskBudget(
        tmp_path, total_bytes=100, min_free_bytes=20, free_bytes=lambda _: 20
    )
    received = budget.reserve(100, written_bytes=100)
    assert budget.used_bytes == 100
    with pytest.raises(StorageError, match="storage.capacity_exhausted"):
        budget.reserve(1)
    received.release()
    assert budget.used_bytes == budget._unwritten == 0


def test_incremental_written_accounting_keeps_full_capacity_and_no_double_free_charge(
    tmp_path,
):
    free = 200
    budget = DiskBudget(
        tmp_path, total_bytes=250, min_free_bytes=20, free_bytes=lambda _: free
    )
    session = budget.reserve(100)
    free -= 60
    session.account_written(60)
    session.account_written(60)
    assert budget.used_bytes == 100
    workspace = budget.reserve(80)
    with pytest.raises(StorageError, match="storage.capacity_exhausted"):
        budget.reserve(1)
    with pytest.raises(StorageError, match="storage.invalid_request"):
        session.account_written(59)
    with pytest.raises(StorageError, match="storage.invalid_request"):
        session.account_written(101)
    session.release()
    workspace.release()
    assert budget.used_bytes == budget._unwritten == 0


@pytest.mark.parametrize("written", [-1, 101, True])
def test_restore_rejects_invalid_written_amounts(tmp_path, written):
    budget = DiskBudget(tmp_path, total_bytes=200, min_free_bytes=0)
    with pytest.raises(StorageError, match="storage.invalid_request"):
        budget.reserve(100, written_bytes=written)
    assert budget.used_bytes == 0


def prepared(tmp_path):
    s3, provider = fake_s3()
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "objects"), s3=s3, default="s3"
    )
    source = tmp_path / "source"
    receipts = []
    for data in [b"aaaa", b"bbbb", b"cccc"]:
        source.write_bytes(data)
        intent = store.prepare(fingerprint(source), "application/octet-stream")
        receipts.append(store.publish(source, intent))
    return store, provider, receipts


@pytest.mark.asyncio
async def test_materialization_single_flight_leases_and_idle_only_eviction(tmp_path):
    store, provider, (a, b, c) = prepared(tmp_path)
    budget = DiskBudget(tmp_path, total_bytes=8, min_free_bytes=0)
    async with StorageWork() as work:
        cache = StorageMaterializations(tmp_path / "cache", budget, store, work)
        try:
            async with cache.acquire(a) as first:
                async with cache.acquire(a) as duplicate:
                    assert duplicate == first
                    assert first.read_bytes() == b"aaaa"
                async with cache.acquire(b) as second:
                    with pytest.raises(
                        StorageError, match="storage.capacity_exhausted"
                    ):
                        async with cache.acquire(c):
                            pass
                    assert first.exists() and second.exists()
                    # A full disk cache is irrelevant to bounded foreground bytes.
                    assert (
                        await work.run(store.read_range, c, start=0, end=3) == b"cccc"
                    )
                async with cache.acquire(c) as third:
                    assert first.exists() and third.exists()
                    assert not second.exists()
            assert budget.used_bytes == 8
        finally:
            await cache.aclose()
        assert budget.used_bytes == 0
        assert not cache.root.exists()
    assert len([call for call in provider.calls if call == ("get", a.key)]) == 1
    store.close()


@pytest.mark.asyncio
async def test_concurrent_materialization_and_cancel_do_not_delete_another_lease(
    tmp_path,
):
    store, provider, (receipt, _, _) = prepared(tmp_path)
    budget = DiskBudget(tmp_path, total_bytes=8, min_free_bytes=0)
    entered, release = Event(), Event()

    def block():
        entered.set()
        assert release.wait(5)

    provider.before_get = block
    async with StorageWork() as work:
        cache = StorageMaterializations(
            tmp_path / "cache", budget, store, work, retain=False
        )
        held = asyncio.Event()
        finish = asyncio.Event()

        async def first():
            async with cache.acquire(receipt):
                pytest.fail("canceled consumer received a lease")

        async def second():
            async with cache.acquire(receipt) as path:
                assert path.read_bytes() == b"aaaa"
                held.set()
                await finish.wait()
                assert path.exists()

        one = asyncio.create_task(first())
        assert await asyncio.to_thread(entered.wait, 5)
        two = asyncio.create_task(second())
        await asyncio.sleep(0)
        one.cancel()
        with pytest.raises(asyncio.CancelledError):
            await one
        release.set()
        await held.wait()
        assert budget.used_bytes == 4
        finish.set()
        await two
        assert budget.used_bytes == 0
        await cache.aclose()
    assert len([call for call in provider.calls if call == ("get", receipt.key)]) == 1
    store.close()


@pytest.mark.asyncio
async def test_idle_eviction_detaches_victim_before_async_unlink(tmp_path, monkeypatch):
    store, _, (receipt, _, _) = prepared(tmp_path)
    budget = DiskBudget(tmp_path, total_bytes=8, min_free_bytes=0)
    async with StorageWork() as work:
        cache = StorageMaterializations(tmp_path / "cache", budget, store, work)
        async with cache.acquire(receipt) as old_path:
            pass
        entered, release, leased, finish = (asyncio.Event() for _ in range(4))
        unlink = cache._unlink

        async def blocked_unlink(entry):
            entered.set()
            await release.wait()
            await unlink(entry)

        monkeypatch.setattr(cache, "_unlink", blocked_unlink)
        eviction = asyncio.create_task(cache.evict_idle())
        await entered.wait()

        async def consumer():
            async with cache.acquire(receipt) as path:
                assert path != old_path
                leased.set()
                await finish.wait()
                assert path.read_bytes() == b"aaaa"

        request = asyncio.create_task(consumer())
        try:
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            assert not leased.is_set()
            release.set()
            await eviction
            await asyncio.wait_for(leased.wait(), 5)
            assert not old_path.exists()
        finally:
            release.set()
            finish.set()
            await asyncio.gather(eviction, request)
            await cache.aclose()
    store.close()


@pytest.mark.asyncio
async def test_low_disk_prevents_download_and_retains_no_file(tmp_path):
    store, provider, (receipt, _, _) = prepared(tmp_path)
    budget = DiskBudget(
        tmp_path, total_bytes=8, min_free_bytes=10, free_bytes=lambda _: 12
    )
    async with StorageWork() as work:
        cache = StorageMaterializations(tmp_path / "cache", budget, store, work)
        with pytest.raises(StorageError, match="storage.capacity_exhausted"):
            async with cache.acquire(receipt):
                pass
        assert not list(cache.root.iterdir())
        assert budget.used_bytes == 0
        await cache.aclose()
    assert not [call for call in provider.calls if call[0] == "get"]
    store.close()
