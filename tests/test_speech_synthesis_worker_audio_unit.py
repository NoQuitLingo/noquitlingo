import asyncio
from pathlib import Path
import sys
import threading

import pytest


SERVICE_ROOT = (
    Path(__file__).resolve().parents[1] / "apps" / "services" / "speech-synthesis"
)
sys.path.insert(0, str(SERVICE_ROOT))

from worker_common.audio import (  # noqa: E402
    run_blocking_until_complete,
    sync_iterable_to_async,
)


@pytest.mark.asyncio
async def test_blocking_call_cancellation_waits_until_the_thread_has_stopped():
    started = threading.Event()
    release = threading.Event()
    stopped = threading.Event()

    def blocking_call():
        try:
            started.set()
            release.wait(timeout=2)
            return b"done"
        finally:
            stopped.set()

    task = asyncio.create_task(run_blocking_until_complete(blocking_call))
    await asyncio.to_thread(started.wait, 1)
    task.cancel()
    await asyncio.sleep(0.05)

    assert task.done() is False
    assert stopped.is_set() is False

    release.set()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=1)
    assert stopped.is_set() is True


@pytest.mark.asyncio
async def test_sync_bridge_close_waits_until_the_model_thread_has_stopped():
    release_model = threading.Event()
    model_stopped = threading.Event()

    def model_output():
        try:
            yield b"first"
            release_model.wait(timeout=2)
            yield b"second"
        finally:
            model_stopped.set()

    chunks = sync_iterable_to_async(model_output, lambda chunk: chunk)
    assert await anext(chunks) == b"first"

    close_task = asyncio.create_task(chunks.aclose())
    try:
        await asyncio.sleep(0.05)
        assert close_task.done() is False
        assert model_stopped.is_set() is False
    finally:
        release_model.set()

    await asyncio.wait_for(close_task, timeout=1)
    assert model_stopped.is_set() is True


@pytest.mark.asyncio
async def test_sync_bridge_close_unblocks_a_producer_waiting_on_backpressure():
    model_stopped = threading.Event()

    def model_output():
        try:
            for index in range(100):
                yield bytes([index])
        finally:
            model_stopped.set()

    chunks = sync_iterable_to_async(
        model_output,
        lambda chunk: chunk,
        queue_size=1,
    )
    assert await anext(chunks) == b"\x00"

    await asyncio.wait_for(chunks.aclose(), timeout=1)

    assert model_stopped.is_set() is True


@pytest.mark.asyncio
async def test_sync_bridge_propagates_factory_failure_without_hanging():
    def failing_factory():
        raise RuntimeError("model setup failed")

    chunks = sync_iterable_to_async(failing_factory, lambda chunk: chunk)

    next_chunk = asyncio.create_task(anext(chunks))
    await asyncio.sleep(0.05)
    assert next_chunk.done() is True
    with pytest.raises(RuntimeError, match="model setup failed"):
        await next_chunk


@pytest.mark.asyncio
async def test_sync_bridge_propagates_iterator_close_failure_without_hanging():
    class FailingCloseIterator:
        emitted = False

        def __iter__(self):
            return self

        def __next__(self):
            if not self.emitted:
                self.emitted = True
                return b"first"
            raise StopIteration

        def close(self):
            raise RuntimeError("model cleanup failed")

    chunks = sync_iterable_to_async(
        FailingCloseIterator,
        lambda chunk: chunk,
    )

    assert await asyncio.wait_for(anext(chunks), timeout=1) == b"first"
    next_chunk = asyncio.create_task(anext(chunks))
    await asyncio.sleep(0.05)
    assert next_chunk.done() is True
    with pytest.raises(RuntimeError, match="model cleanup failed"):
        await next_chunk
