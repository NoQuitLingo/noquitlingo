"""Public range leases share one bounded physical GET, never copied members."""

import asyncio
from contextlib import contextmanager
import gc
from threading import Event
import weakref

import pytest

from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
    fingerprint,
)
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork
from tests.helpers.managed_storage import fake_s3


class Ranges:
    def __init__(self, payload=bytes(range(64)), *, blocked=False):
        self.payload = payload
        self.calls = []
        self.started = asyncio.Event()
        self.ready = asyncio.Event()
        if not blocked:
            self.ready.set()

    async def __call__(self, start, end):
        self.calls.append((start, end))
        self.started.set()
        await self.ready.wait()
        return self.payload[start : end + 1]


def unexpected(*_):
    pytest.fail("a cache hit must not issue another GET")


@contextmanager
def paused_gc():
    enabled = gc.isenabled()
    gc.disable()
    try:
        yield
    finally:
        if enabled:
            gc.enable()


@pytest.mark.asyncio
async def test_one_actual_provider_get_owns_members_gaps_and_retained_subviews(
    tmp_path, monkeypatch
):
    s3, provider = fake_s3()
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "objects"), s3=s3, default="s3"
    )
    source = tmp_path / "source"
    source.write_bytes(b"abcdGAPSijklmnopqrstuvwx")
    receipt = store.publish(
        source, store.prepare(fingerprint(source), "application/octet-stream")
    )
    spans = []
    original_get = provider.get_object

    def get(**kwargs):
        spans.append(kwargs["Range"])
        return original_get(**kwargs)

    monkeypatch.setattr(provider, "get_object", get)
    cache = StorageReadCache(total_bytes=64, retained_bytes=32)
    try:
        async with StorageWork() as work:

            async def load(start, end):
                return await work.run(store.read_range, receipt, start=start, end=end)

            async with cache.borrow_range(receipt, 0, 3, load, batch_end=15) as first:
                assert first == b"abcd" and first.readonly
                assert len(first.obj) == 16
                async with cache.borrow_range(
                    receipt, 8, 11, unexpected, batch_end=23
                ) as second:
                    assert second == b"ijkl" and second.obj is first.obj
                async with cache.borrow_range(receipt, 4, 7, unexpected) as gap:
                    assert gap == b"GAPS" and gap.obj is first.obj
                assert cache.used_bytes == 16
                assert len(cache._entries) == 1
            with pytest.raises(ValueError, match="released memoryview"):
                len(first)
            async with cache.borrow_range(receipt, 12, 15, unexpected) as retained:
                assert retained == b"mnop"
            assert spans == ["bytes=0-15"]
            assert provider.calls.count(("get", receipt.key)) == 1
    finally:
        await cache.aclose()
        store.close()
    assert cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("generic_first", [False, True])
@pytest.mark.parametrize("completed", [False, True])
async def test_generic_exact_and_range_reads_join_in_both_directions(
    generic_first, completed
):
    cache = StorageReadCache(total_bytes=64, retained_bytes=32)
    load = Ranges(blocked=not completed)

    async def first():
        if generic_first:
            async with cache.read(("receipt", 0, 7), 8, lambda: load(0, 7)) as data:
                assert isinstance(data, bytes) and data == bytes(range(8))
        else:
            async with cache.borrow_range("receipt", 0, 3, load, batch_end=7) as data:
                assert data == bytes(range(4))

    async def second():
        if generic_first:
            async with cache.borrow_range(
                "receipt", 2, 3, unexpected, batch_end=63
            ) as data:
                assert data == b"\x02\x03"
        else:
            async with cache.read(("receipt", 0, 7), 8, unexpected) as data:
                assert isinstance(data, bytes) and data == bytes(range(8))

    one = asyncio.create_task(first())
    try:
        await load.started.wait()
        if completed:
            await one
        two = asyncio.create_task(second())
        await asyncio.sleep(0)
        assert load.calls == [(0, 7)]
        if not completed:
            assert not two.done()
            assert cache.used_bytes == 16
        load.ready.set()
        await asyncio.gather(one, two)
        await second()
        assert load.calls == [(0, 7)]
        assert cache.used_bytes == 8
    finally:
        load.ready.set()
        await one
        await cache.aclose()


@pytest.mark.asyncio
async def test_containment_prefers_completed_then_smallest_parent():
    cache = StorageReadCache(total_bytes=128, retained_bytes=64)
    broad, narrow = Ranges(), Ranges(blocked=True)
    try:
        async with cache.read(("r", 0, 15), 16, lambda: broad(0, 15)) as large:

            async def fill_narrow():
                async with cache.read(("r", 2, 5), 4, lambda: narrow(2, 5)):
                    pass

            pending = asyncio.create_task(fill_narrow())
            await narrow.started.wait()
            try:
                async with asyncio.timeout(2):
                    async with cache.borrow_range("r", 3, 4, unexpected) as hit:
                        assert hit.obj is large  # Completed beats smaller in-flight.
            finally:
                narrow.ready.set()
                await pending
            async with cache.borrow_range("r", 3, 4, unexpected) as hit:
                assert hit == b"\x03\x04" and len(hit.obj) == 4
            async with cache.read(("r", 3, 4), 2, lambda: broad(3, 4)) as exact:
                async with cache.borrow_range("r", 3, 4, unexpected) as hit:
                    assert hit.obj is exact  # Smallest completed, including exact.
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("inflight", [False, True])
@pytest.mark.parametrize("generic", [False, True])
@pytest.mark.parametrize("start,end", [(8, 15), (0, 5), (0, 1)])
async def test_overlapping_proposals_fall_back_to_one_explicitly_bounded_exact_get(
    inflight, generic, start, end
):
    cache = StorageReadCache(total_bytes=128, retained_bytes=64)
    existing, demand = Ranges(blocked=inflight), Ranges()

    async def first():
        if generic:
            async with cache.read(("r", 4, 11), 8, lambda: existing(4, 11)):
                pass
        else:
            async with cache.borrow_range("r", 4, 11, existing):
                pass

    one = asyncio.create_task(first())
    try:
        await existing.started.wait()
        if not inflight:
            await one
        async with cache.borrow_range("r", start, end, demand, batch_end=20) as data:
            assert data == bytes(range(start, end + 1))
            assert len(data.obj) == end - start + 1
        assert existing.calls == [(4, 11)]
        assert demand.calls == [(start, end)]  # No stitch, widen, or second GET.
        assert sum(b - a + 1 for a, b in existing.calls + demand.calls) == (
            8 + end - start + 1
        )
    finally:
        existing.ready.set()
        await one
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("field", range(6))
async def test_full_receipt_identity_is_required_and_other_receipts_do_not_overlap(
    field,
):
    receipt = ("endpoint", "bucket", "key", "version", "etag", "sha256")
    changed = list(receipt)
    changed[field] += "-different"
    other = tuple(changed)
    first, second = Ranges(), Ranges(b"Z" * 64)
    cache = StorageReadCache(total_bytes=64, retained_bytes=32)
    try:
        async with cache.borrow_range(receipt, 0, 3, first, batch_end=7):
            async with cache.borrow_range(other, 0, 3, second, batch_end=7) as data:
                assert data == b"ZZZZ"
                assert len(data.obj) == 8
        assert first.calls == second.calls == [(0, 7)]
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "limits",
    [
        {"retained_bytes": 0},
        {"max_entries": 0},
        {"total_bytes": 8, "retained_bytes": 8},
        {"retained_bytes": 7},
        {"speculative_bytes": 7},
        {"speculative_fills": 0},
        {"max_fills": 1},
    ],
)
async def test_optional_refusal_never_refuses_an_admissible_exact_foreground(limits):
    config = {"total_bytes": 32, "retained_bytes": 16, **limits}
    cache, load = StorageReadCache(**config), Ranges()
    try:
        async with cache.borrow_range("r", 2, 5, load, batch_end=9) as data:
            assert data == bytes(range(2, 6))
            assert cache.used_bytes == 4
        assert load.calls == [(2, 5)]
    finally:
        await cache.aclose()
    assert cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("pending", [False, True])
@pytest.mark.parametrize("limit", ["bytes", "entries"])
async def test_real_retention_room_includes_pending_fills_and_entry_count(
    pending, limit
):
    cache = StorageReadCache(
        total_bytes=64,
        retained_bytes=8 if limit == "bytes" else 32,
        max_entries=1 if limit == "entries" else 8,
    )
    occupied, load = Ranges(blocked=pending), Ranges()

    async def occupy():
        async with cache.read("retained", 4, lambda: occupied(0, 3)):
            pass

    task = asyncio.create_task(occupy())
    try:
        await occupied.started.wait()
        if not pending:
            await task
        async with cache.borrow_range("r", 0, 3, load, batch_end=7) as data:
            assert data == bytes(range(4))
        assert load.calls == [(0, 3)]
    finally:
        occupied.ready.set()
        await task
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("speculative", [False, True])
async def test_decoder_reservations_share_optional_byte_admission(speculative):
    cache = StorageReadCache(total_bytes=20, retained_bytes=16, speculative_bytes=8)
    load = Ranges()
    try:
        with cache.reserve(1 if speculative else 8, speculative=speculative):
            async with cache.borrow_range("r", 0, 3, load, batch_end=7) as data:
                assert data == bytes(range(4))
                assert cache.used_bytes == (5 if speculative else 12)
            assert load.calls == [(0, 3)]
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("needs_eviction", [False, True])
async def test_only_mandatory_2m_admission_can_evict_idle_entries(needs_eviction):
    cache = StorageReadCache(total_bytes=24, retained_bytes=24)
    load = Ranges()
    size = 6 if needs_eviction else 4
    try:
        for key in ("oldest", "keep"):
            async with cache.read(key, 8, lambda: load(0, 7)):
                pass
        async with cache.borrow_range("r", 16, 16 + size - 1, load, batch_end=27):
            pass
        assert load.calls == [(0, 7), (0, 7), (16, 16 + size - 1)]
        async with cache.read("keep", 8, unexpected):
            pass
        assert ("oldest" not in cache._entries) == needs_eviction
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_optional_parent_keeps_eviction_priority_after_foreground_borrows():
    cache, load = StorageReadCache(total_bytes=24, retained_bytes=16), Ranges()
    try:
        async with cache.read("foreground", 4, lambda: load(16, 19)):
            pass
        async with cache.borrow_range("r", 0, 3, load, batch_end=7):
            async with cache.read(("r", 0, 7), 8, unexpected):
                assert cache._entries[("r", 0, 7)].speculative
            async with cache.borrow_range("r", 5, 7, unexpected):
                assert cache._entries[("r", 0, 7)].speculative
        with cache.reserve(16):
            assert cache.used_bytes == 20
            async with cache.read("foreground", 4, unexpected):
                pass
        async with cache.borrow_range("r", 0, 3, load):
            pass
        assert load.calls == [(16, 19), (0, 7), (0, 3)]
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_one_optional_fill_counts_global_and_speculative_and_charges_2s_s_zero():
    cache = StorageReadCache(
        total_bytes=32, retained_bytes=16, max_fills=2, speculative_fills=1
    )
    first, second = Ranges(blocked=True), Ranges(blocked=True)
    finish = asyncio.Event()

    async def consume(receipt, load):
        async with cache.borrow_range(receipt, 0, 3, load, batch_end=7):
            await finish.wait()

    one = asyncio.create_task(consume("one", first))
    two = None
    try:
        await first.started.wait()
        assert cache.used_bytes == 16
        assert (cache._fills, cache._speculative, cache._speculative_bytes) == (1, 1, 8)
        two = asyncio.create_task(consume("two", second))
        await second.started.wait()
        assert second.calls == [(0, 3)]  # Optional slot full; foreground still fits.
        assert cache.used_bytes == 24
        assert (cache._fills, cache._speculative) == (2, 1)
        async with cache.read("speculative", 1, unexpected, speculative=True) as skip:
            assert skip is None
        with pytest.raises(StorageError, match="storage.busy"):
            async with cache.borrow_range("third", 0, 0, unexpected):
                pass
        first.ready.set()
        second.ready.set()
        # Wait for actual completion, not a timed sleep.
        async with cache.borrow_range("one", 0, 7, unexpected):
            async with cache.borrow_range("two", 0, 3, unexpected):
                assert cache.used_bytes == 12
                assert (cache._fills, cache._speculative, cache._speculative_bytes) == (
                    0,
                    0,
                    0,
                )
    finally:
        first.ready.set()
        second.ready.set()
        finish.set()
        await asyncio.gather(*(t for t in (one, two) if t is not None))
        await cache.aclose()
    assert cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "start,end,batch_end",
    [
        (True, 3, None),
        (0, True, None),
        (0.0, 3, None),
        (0, 3.0, None),
        (-1, 3, None),
        (4, 3, None),
        (0, 3, True),
        (0, 3, 7.0),
        (0, 3, "7"),
        (0, 3, 2),
    ],
)
async def test_range_arguments_require_strict_ordered_integers(start, end, batch_end):
    cache = StorageReadCache()
    try:
        with pytest.raises(StorageError, match="storage.invalid_range"):
            async with cache.borrow_range(
                "r", start, end, unexpected, batch_end=batch_end
            ):
                pass
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("large_demand", [False, True])
async def test_expansion_cap_includes_gaps_and_never_truncates_mandatory_demand(
    large_demand,
):
    cap = 128 * 1024
    load = Ranges(bytes(range(256)) * 1024)
    cache = StorageReadCache(total_bytes=4 * cap, retained_bytes=2 * cap)
    end = cap + 20 if large_demand else 23
    try:
        async with cache.borrow_range("r", 20, end, load, batch_end=2 * cap) as data:
            assert data == load.payload[20 : end + 1]
            assert len(data.obj) == (cap + 1 if large_demand else cap)
        assert load.calls == [(20, end if large_demand else 20 + cap - 1)]
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["short", "long", "mutable", "error"])
async def test_failed_shared_fill_releases_every_limit_and_allows_retry(failure):
    cache = StorageReadCache(total_bytes=16, retained_bytes=8, speculative_bytes=8)
    started, ready = asyncio.Event(), asyncio.Event()
    calls = 0

    async def bad(start, end):
        nonlocal calls
        calls += 1
        started.set()
        await ready.wait()
        if failure == "error":
            raise StorageError("storage.local_io_failed")
        return {"short": b"short", "long": b"too many bytes", "mutable": bytearray(8)}[
            failure
        ]

    async def consume(start, end):
        async with cache.borrow_range("r", start, end, bad, batch_end=7):
            pytest.fail("bad fill yielded bytes")

    one = asyncio.create_task(consume(0, 3))
    await started.wait()
    two = asyncio.create_task(consume(4, 7))
    await asyncio.sleep(0)
    ready.set()
    results = await asyncio.gather(one, two, return_exceptions=True)
    assert all(isinstance(result, StorageError) for result in results)
    assert calls == 1
    assert cache.used_bytes == 0
    assert not cache._entries
    assert (cache._fills, cache._speculative, cache._speculative_bytes) == (0, 0, 0)
    good = Ranges()
    try:
        async with cache.borrow_range("r", 0, 3, good, batch_end=7) as data:
            assert data == bytes(range(4))
        assert good.calls == [(0, 7)]
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel_all", [False, True])
async def test_cancel_one_vs_all_drains_blocking_builder_and_enclosing_lease(
    cancel_all,
):
    entered, release = Event(), Event()
    cache = StorageReadCache(total_bytes=16, retained_bytes=8)
    leases = set()
    calls = []
    async with StorageWork(workers=1) as work:

        def get(start, end):
            calls.append((start, end))
            builder = bytearray(end - start + 1)
            entered.set()
            assert release.wait(5)
            return bytes(builder)

        async def consume(name, start, end):
            leases.add(name)
            try:
                async with cache.borrow_range(
                    "r",
                    start,
                    end,
                    lambda a, b: work.run(get, a, b),
                    batch_end=7,
                ) as data:
                    assert data == bytes(end - start + 1)
            finally:
                leases.remove(name)

        one = asyncio.create_task(consume("one", 0, 3))
        two = closing = None
        try:
            assert await asyncio.to_thread(entered.wait, 5)
            two = asyncio.create_task(consume("two", 4, 7))
            await asyncio.sleep(0)
            one.cancel()
            with pytest.raises(asyncio.CancelledError):
                await one
            assert leases == {"two"}
            assert cache.used_bytes == 16 and not two.done()
            if cancel_all:
                two.cancel()
                await asyncio.sleep(0)
                two.cancel()
                await asyncio.sleep(0)
                closing = asyncio.create_task(cache.aclose())
                await asyncio.sleep(0)
                closing.cancel()
                await asyncio.sleep(0)
                closing.cancel()
                await asyncio.sleep(0)
                assert not two.done() and not closing.done()
                assert leases == {"two"}
                assert cache.used_bytes == 16  # Builder is still physically live.
                assert work._admitted == 1
            release.set()
            if cancel_all:
                with pytest.raises(asyncio.CancelledError):
                    await two
                with pytest.raises(asyncio.CancelledError):
                    await closing
            else:
                await two
                assert cache.used_bytes == 8
            assert calls == [(0, 7)]
            assert not leases
        finally:
            release.set()
            await asyncio.gather(
                *(t for t in (one, two, closing) if t), return_exceptions=True
            )
            await cache.aclose()
    assert cache.used_bytes == 0
    assert (cache._fills, cache._speculative, cache._speculative_bytes) == (0, 0, 0)


@pytest.mark.asyncio
async def test_canceling_detached_get_still_vetoes_overlapping_optional_expansion():
    entered, release = Event(), Event()
    cache = StorageReadCache(
        total_bytes=64, retained_bytes=32, max_fills=3, speculative_fills=2
    )
    retry = Ranges()
    async with StorageWork(workers=1) as work:

        def get(start, end):
            entered.set()
            assert release.wait(5)
            return bytes(end - start + 1)

        async def consume():
            async with cache.borrow_range(
                "r", 0, 3, lambda a, b: work.run(get, a, b), batch_end=7
            ):
                pytest.fail("canceled reader got a view")

        task = asyncio.create_task(consume())
        try:
            assert await asyncio.to_thread(entered.wait, 5)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done() and cache.used_bytes == 16
            async with cache.borrow_range("r", 4, 9, retry, batch_end=15) as data:
                assert data == bytes(range(4, 10))
                assert retry.calls == [(4, 9)]
                assert cache.used_bytes == 22
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
        finally:
            release.set()
            await asyncio.gather(task, return_exceptions=True)
            await cache.aclose()
    assert cache.used_bytes == 0


@pytest.mark.asyncio
async def test_physical_task_canceled_before_start_retires_admission_without_loader():
    cache = StorageReadCache(total_bytes=16, retained_bytes=8)
    loop = asyncio.get_running_loop()
    original = loop.get_task_factory()

    def cancel_before_start(loop, coroutine, **kwargs):
        task = asyncio.Task(coroutine, loop=loop, **kwargs)
        task.cancel()
        return task

    loop.set_task_factory(cancel_before_start)
    try:
        with pytest.raises(asyncio.CancelledError):
            async with cache.borrow_range("r", 0, 3, unexpected, batch_end=7):
                pass
        assert cache.used_bytes == 0
        assert (cache._fills, cache._speculative, cache._speculative_bytes) == (0, 0, 0)
    finally:
        loop.set_task_factory(original)
        await cache.aclose()


@pytest.mark.asyncio
async def test_shutdown_waits_for_current_range_and_decoder_reservation_owner():
    cache, load = StorageReadCache(total_bytes=32, retained_bytes=16), Ranges()
    held, finish = asyncio.Event(), asyncio.Event()
    views = []

    async def consume():
        with cache.reserve(3):
            async with cache.borrow_range("r", 0, 3, load, batch_end=7) as data:
                views.append(data)
                held.set()
                await finish.wait()
                assert data == bytes(range(4))

    consumer = asyncio.create_task(consume())
    await held.wait()
    closing = asyncio.create_task(cache.aclose())
    try:
        await asyncio.sleep(0)
        closing.cancel()
        await asyncio.sleep(0)
        closing.cancel()
        await asyncio.sleep(0)
        assert not closing.done()
        assert cache.used_bytes == 11
        with pytest.raises(StorageError, match="storage.closed"):
            async with cache.borrow_range("r", 0, 3, unexpected):
                pass
        finish.set()
        await consumer
        with pytest.raises(asyncio.CancelledError):
            await closing
        with pytest.raises(ValueError, match="released memoryview"):
            len(views[0])
    finally:
        finish.set()
        await asyncio.gather(consumer, closing, return_exceptions=True)
        await cache.aclose()
    assert cache.used_bytes == 0


class Marker:
    pass


class OwnedBytes(bytes):
    def __new__(cls, size, references):
        value = super().__new__(cls, bytes(size))
        value.owner = Marker()
        references.append(weakref.ref(value.owner))
        return value


@pytest.mark.asyncio
@pytest.mark.parametrize("retained", [False, True])
async def test_released_subview_task_and_entry_do_not_own_uncharged_parent(
    monkeypatch, retained
):
    cache = StorageReadCache(total_bytes=32, retained_bytes=16 if retained else 0)
    references, tasks, views = [], [], []
    original_leave = cache._leave

    async def observe_release(entry):
        assert entry.users > 0 and cache.used_bytes == entry.size
        for view in views:
            with pytest.raises(ValueError, match="released memoryview"):
                len(view)
        await original_leave(entry)

    monkeypatch.setattr(cache, "_leave", observe_release)

    async def load(start, end):
        tasks.append(asyncio.current_task())
        return OwnedBytes(end - start + 1, references)

    with paused_gc():
        with pytest.raises(RuntimeError, match="consumer failed") as failure:
            async with cache.borrow_range("r", 0, 3, load, batch_end=7) as data:
                entry = next(iter(cache._entries.values()))
                views.append(data)
                assert data.readonly and data.obj is entry.data
                assert len(data.obj) == (8 if retained else 4)
                assert tasks[0].result() is None
                with pytest.raises(TypeError):
                    data[0] = 1
                raise RuntimeError("consumer failed")
        assert failure.value is not None  # Keep the consumer traceback alive.
        if retained:
            assert references[0]() is not None and cache.used_bytes == 8
        await cache.aclose()
        assert entry.data is None and entry.task is None and entry.charge == 0
        assert references[0]() is None  # No collection; stale task/entry/view survive.
        assert cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_drained_worker_failure_frames_cannot_keep_parent_after_capacity_reuse(
    cancel,
):
    cache = StorageReadCache(total_bytes=16, retained_bytes=8)
    entered, release = Event(), Event()
    references = []
    async with StorageWork(workers=1) as work:

        def get(start, end):
            payload = OwnedBytes(end - start + 1, references)
            entered.set()
            assert release.wait(5)
            try:
                raise RuntimeError("builder failed")
            except RuntimeError:
                assert len(payload) == 8
                raise StorageError("storage.local_io_failed") from None

        async def consume():
            async with cache.borrow_range(
                "r", 0, 3, lambda a, b: work.run(get, a, b), batch_end=7
            ):
                pytest.fail("failed GET yielded a view")

        with paused_gc():
            task = asyncio.create_task(consume())
            try:
                assert await asyncio.to_thread(entered.wait, 5)
                assert references[0]() is not None
                if cancel:
                    task.cancel()
                    await asyncio.sleep(0)
                    task.cancel()
                    await asyncio.sleep(0)
                    assert not task.done() and cache.used_bytes == 16
                release.set()
                with pytest.raises(asyncio.CancelledError if cancel else StorageError):
                    await task
                assert cache.used_bytes == 0
                assert references[0]() is None
                with cache.reserve(16):
                    assert references[0]() is None
            finally:
                release.set()
                await asyncio.gather(task, return_exceptions=True)
                await cache.aclose()
