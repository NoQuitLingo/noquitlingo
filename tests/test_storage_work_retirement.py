"""Executor completion must transfer payloads, not await worker-frame retirement."""

import asyncio
from concurrent.futures import Future
import gc
import threading
import weakref

import pytest

from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import StorageWork


class Payload(list):
    pass


def hold_notified_worker(monkeypatch):
    """Notify asyncio, then keep the real executor WorkItem frame alive."""
    notified, retire = threading.Event(), threading.Event()
    original = Future._invoke_callbacks

    def invoke(future):
        managed = threading.current_thread().name.startswith("managed-storage")
        if managed:
            notified.set()
        original(future)
        if managed:
            assert retire.wait(15)

    monkeypatch.setattr(Future, "_invoke_callbacks", invoke)
    return notified, retire


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
@pytest.mark.parametrize("fail", [False, True])
async def test_inputs_retire_before_completed_future_allows_capacity_reuse(
    monkeypatch, cancel, fail
):
    notified, retire = hold_notified_worker(monkeypatch)
    started, release = threading.Event(), threading.Event()

    def operation(payload):
        assert payload == ["input"]
        started.set()
        assert release.wait(15)
        if fail:
            raise StorageError("storage.local_io_failed")
        return 42

    async def consume(work, payload):
        try:
            return await work.run(operation, payload)
        except BaseException as exc:
            payload = None
            # Domain owners still retire failed operation traceback frames after
            # draining. This cannot clear an executing executor WorkItem frame.
            discard_reader_failure_frames(exc)
            raise

    was_enabled = gc.isenabled()
    gc.disable()
    try:
        async with StorageWork(workers=1) as work:
            payload = Payload(["input"])
            reference = weakref.ref(payload)
            task = asyncio.create_task(consume(work, payload))
            del payload
            try:
                assert await asyncio.to_thread(started.wait, 15)
                if cancel:
                    task.cancel()
                    await asyncio.sleep(0)
                    task.cancel()
                release.set()
                if cancel or fail:
                    with pytest.raises(
                        asyncio.CancelledError if cancel else StorageError
                    ):
                        await task
                else:
                    assert await task == 42
                assert notified.is_set()
                assert work._admitted == 0
                assert reference() is None
            finally:
                release.set()
                retire.set()
                await asyncio.gather(task, return_exceptions=True)
    finally:
        if was_enabled:
            gc.enable()


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_result_transfers_out_of_both_futures_before_worker_frame_retires(
    monkeypatch, cancel
):
    notified, retire = hold_notified_worker(monkeypatch)
    started, release = threading.Event(), threading.Event()
    references = []

    def operation():
        output = Payload(["output"])
        references.append(weakref.ref(output))
        started.set()
        assert release.wait(15)
        return output

    async def consume(work):
        try:
            output = await work.run(operation)
            assert output == ["output"]
            del output
        except BaseException as exc:
            discard_reader_failure_frames(exc)
            raise

    was_enabled = gc.isenabled()
    gc.disable()
    try:
        async with StorageWork(workers=1) as work:
            task = asyncio.create_task(consume(work))
            try:
                assert await asyncio.to_thread(started.wait, 15)
                if cancel:
                    task.cancel()
                    await asyncio.sleep(0)
                    task.cancel()
                release.set()
                if cancel:
                    with pytest.raises(asyncio.CancelledError):
                        await task
                else:
                    await task
                assert notified.is_set()
                assert work._admitted == 0
                assert references[0]() is None
            finally:
                release.set()
                retire.set()
                await asyncio.gather(task, return_exceptions=True)
    finally:
        if was_enabled:
            gc.enable()
