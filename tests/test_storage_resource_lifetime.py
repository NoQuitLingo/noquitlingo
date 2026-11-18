"""Accepted provider resources retain bounded, guaranteed teardown admission."""

import asyncio
from threading import Event

import pytest

from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import StorageWork


@pytest.mark.asyncio
@pytest.mark.parametrize("queued", [0, 1])
async def test_close_waits_past_foreground_queue_deadline_and_shutdown(queued):
    work = StorageWork(workers=1, queued=queued, queue_timeout=0.02, owned_resources=1)
    entered, release = Event(), Event()
    closed = []
    scope = work.resource(lambda: "body", close=closed.append)
    assert await scope.__aenter__() == "body"
    with pytest.raises(StorageError, match="storage.busy"):
        async with work.resource(lambda: "second", close=closed.append):
            pytest.fail("unbounded resource admission")

    def occupy():
        entered.set()
        assert release.wait(5)

    busy = asyncio.create_task(work.run(occupy))
    assert await asyncio.to_thread(entered.wait, 5)
    closing = asyncio.create_task(scope.__aexit__(None, None, None))
    stopping = asyncio.create_task(work.aclose())
    try:
        await asyncio.sleep(0.04)
        closing.cancel()
        await asyncio.sleep(0)
        closing.cancel()
        await asyncio.sleep(0)
        assert not closing.done() and not stopping.done()
        assert work._resources == 1 and closed == []
    finally:
        release.set()
        await busy
        with pytest.raises(asyncio.CancelledError):
            await closing
        await stopping
    assert closed == ["body"]
    assert work._resources == work._admitted == 0


@pytest.mark.asyncio
async def test_canceled_acquisition_discards_once_using_its_existing_worker_slot():
    work = StorageWork(workers=1, queued=0, owned_resources=1)
    entered, release = Event(), Event()
    closed = []

    def acquire():
        entered.set()
        assert release.wait(5)
        return "body"

    async def consume():
        async with work.resource(acquire, close=closed.append):
            pytest.fail("canceled acquisition was delivered")

    task = asyncio.create_task(consume())
    assert await asyncio.to_thread(entered.wait, 5)
    task.cancel()
    await asyncio.sleep(0)
    task.cancel()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    await work.aclose()
    assert closed == ["body"]
    assert work._resources == work._admitted == 0


@pytest.mark.asyncio
async def test_failed_acquisition_releases_cleanup_reservation():
    work = StorageWork(workers=1, queued=0, owned_resources=1)

    def failed():
        raise StorageError("storage.not_found")

    closed = []
    with pytest.raises(StorageError, match="storage.not_found"):
        async with work.resource(failed, close=closed.append):
            pass
    assert not closed and work._resources == 0
    async with work.resource(lambda: "accepted", close=closed.append):
        assert await work.run(lambda: "read") == "read"
    await work.aclose()
    assert closed == ["accepted"]
