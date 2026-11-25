"""Single-host deployment contracts, including actual cross-process exclusion."""

import asyncio
import json
import os
import subprocess
import sys
import threading

import pytest

from app.services.core.deployment_runtime import (
    DeploymentMiddleware,
    DeploymentRuntime,
    HostLock,
    resource_lock,
    producer_sleep,
    producer_wait,
)


@pytest.mark.asyncio
async def test_drain_waits_for_full_http_scope_and_detached_descendants(tmp_path):
    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    runtime.serving()
    response_sent, release_scope, release_child = (asyncio.Event() for _ in range(3))
    messages = []

    async def child():
        await release_child.wait()

    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"done"})
        asyncio.create_task(child())
        response_sent.set()
        await release_scope.wait()  # ASGI/background cleanup after final body.

    async def send(message):
        messages.append(message)

    async def receive():
        return {"type": "http.request", "body": b""}

    try:
        request = asyncio.create_task(
            DeploymentMiddleware(app)({"type": "http", "path": "/work"}, receive, send)
        )
        await asyncio.wait_for(response_sent.wait(), 2)
        await runtime.drain()
        runtime.seal()
        assert runtime.snapshot()["http_active"] == 1
        assert not runtime.snapshot()["can_stop"]
        release_scope.set()
        await request
        assert runtime.snapshot()["http_active"] == 0
        assert runtime.snapshot()["background_jobs"] == 1
        await DeploymentMiddleware(app)(
            {"type": "http", "path": "/late"}, receive, send
        )
        assert messages[-2]["status"] == 503
        release_child.set()
        await asyncio.sleep(0.3)
        assert runtime.snapshot()["can_stop"]
    finally:
        release_scope.set()
        release_child.set()
        await runtime.close()


@pytest.mark.asyncio
async def test_existing_websocket_is_not_closed_by_drain_or_seal(tmp_path):
    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    runtime.serving()
    accepted, finish = asyncio.Event(), asyncio.Event()
    messages = []

    async def app(scope, receive, send):
        await send({"type": "websocket.accept"})
        accepted.set()
        await finish.wait()
        await send({"type": "websocket.close", "code": 1000})

    async def send(message):
        messages.append(message)

    try:
        connection = asyncio.create_task(
            DeploymentMiddleware(app)({"type": "websocket", "path": "/ws"}, None, send)
        )
        await accepted.wait()
        await runtime.drain()
        runtime.seal()
        assert runtime.snapshot()["websocket_active"] == 1
        assert messages == [{"type": "websocket.accept"}]
        finish.set()
        await connection
        await asyncio.sleep(0.3)
        assert messages[-1]["code"] == 1000
        assert runtime.snapshot()["can_stop"]
    finally:
        finish.set()
        await runtime.close()


@pytest.mark.asyncio
async def test_verified_live_peer_skips_recovery_and_blocks_independent_producers(
    tmp_path,
):
    script = """
import asyncio, sys
from pathlib import Path
from app.services.core.deployment_runtime import DeploymentRuntime
async def main():
    runtime = DeploymentRuntime(Path(sys.argv[1]), 'app', 'v1')
    await runtime.start()
    runtime.serving()
    print(runtime.id, flush=True)
    await asyncio.to_thread(sys.stdin.readline)
    await runtime.close()
asyncio.run(main())
"""
    child = subprocess.Popen(
        [sys.executable, "-c", script, str(tmp_path)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    candidate = None
    try:
        predecessor = await asyncio.wait_for(
            asyncio.to_thread(child.stdout.readline), 5
        )
        predecessor = predecessor.strip()
        assert len(predecessor) == 32, (
            child.stderr.read() if child.poll() is not None else "missing identity"
        )
        with pytest.raises(RuntimeError, match="explicit predecessor"):
            await DeploymentRuntime(tmp_path, "blue", "v2").start()
        candidate = DeploymentRuntime(tmp_path, "blue", "v2", predecessor=predecessor)
        await candidate.start()
        candidate.serving()
        assert candidate.overlap
        called = asyncio.Event()

        async def produce():
            called.set()

        producer = candidate.start_background("test-producer", produce)
        await asyncio.sleep(0.05)
        assert not called.is_set()
        child.stdin.write("finish\n")
        child.stdin.flush()
        assert await asyncio.to_thread(child.wait, 5) == 0
        await asyncio.wait_for(called.wait(), 3)
        await producer
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=5)
        if candidate:
            await candidate.close()


def test_shared_reader_lock_excludes_collector_in_another_process(tmp_path):
    lock_path = tmp_path / "reader.lock"
    owner = HostLock(lock_path, shared=True)
    assert owner.acquire()
    script = """
import json, sys
from pathlib import Path
from app.services.core.deployment_runtime import HostLock
lock = HostLock(Path(sys.argv[1]), shared=sys.argv[2] == 'shared')
print(json.dumps(lock.acquire()))
lock.close()
"""
    try:

        def acquire(kind):
            result = subprocess.run(
                [sys.executable, "-c", script, str(lock_path), kind],
                capture_output=True,
                text=True,
                timeout=10,
                check=True,
            )
            return json.loads(result.stdout)

        # The Windows CRT fallback serializes readers conservatively; the
        # production Linux runtime uses flock's actual shared-reader mode.
        assert acquire("shared") is (os.name != "nt")
        assert acquire("exclusive") is False
    finally:
        owner.close()
    assert acquire("exclusive") is True


@pytest.mark.asyncio
async def test_cancelled_awaiter_does_not_hide_running_native_work(tmp_path):
    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    runtime.serving()
    entered, finish = threading.Event(), threading.Event()

    def blocking_work():
        entered.set()
        finish.wait(10)

    try:
        with runtime.own_work():
            task = asyncio.create_task(asyncio.to_thread(blocking_work))
        assert await asyncio.to_thread(entered.wait, 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await runtime.drain()
        runtime.seal()
        assert runtime.snapshot()["resource_work"] == 1
        assert not runtime.snapshot()["can_stop"]
        finish.set()
        for _ in range(20):
            await asyncio.sleep(0.05)
            if runtime.snapshot()["can_stop"]:
                break
        assert runtime.snapshot()["can_stop"]
    finally:
        finish.set()
        await runtime.close()


@pytest.mark.asyncio
async def test_anyio_thread_completion_survives_awaiter_cancellation(tmp_path):
    from starlette.concurrency import run_in_threadpool

    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    runtime.serving()
    entered, finish = threading.Event(), threading.Event()

    def native_work():
        entered.set()
        finish.wait(10)

    try:
        with runtime.own_work():
            task = asyncio.create_task(run_in_threadpool(native_work))
        assert await asyncio.to_thread(entered.wait, 2)
        task.cancel()
        await runtime.drain()
        runtime.seal()
        assert not task.done()
        assert runtime.snapshot()["background_jobs"] > 0
        assert not runtime.snapshot()["can_stop"]
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.sleep(0.3)
        assert runtime.snapshot()["can_stop"]
    finally:
        finish.set()
        await runtime.close()


@pytest.mark.asyncio
async def test_pausing_producer_finishes_its_current_work_before_handoff(tmp_path):
    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    runtime.serving()
    entered, finish = asyncio.Event(), asyncio.Event()
    cycles = []

    async def producer():
        while True:
            cycles.append("started")
            entered.set()
            await finish.wait()
            cycles.append("finished")
            await producer_sleep(3600)

    try:
        runtime.start_background("refresh", producer)
        await entered.wait()
        paused = asyncio.create_task(runtime.pause_background())
        await asyncio.sleep(0.05)
        assert not paused.done()
        assert cycles == ["started"]
        finish.set()
        await asyncio.wait_for(paused, 2)
        assert cycles == ["started", "finished"]
        assert runtime.snapshot()["producers_active"] == 0
    finally:
        finish.set()
        await runtime.close()


@pytest.mark.asyncio
async def test_signalled_producer_wakes_and_stops_on_deployment_pause(tmp_path):
    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    runtime.serving()
    waiting, signal, resumed = (asyncio.Event() for _ in range(3))

    async def producer():
        waiting.set()
        await producer_wait(signal, timeout=None)
        signal.clear()
        resumed.set()
        await producer_wait(signal, timeout=None)

    task = runtime.start_background("signalled-producer", producer)
    try:
        await asyncio.wait_for(waiting.wait(), 2)
        signal.set()
        await asyncio.wait_for(resumed.wait(), 2)
        await asyncio.wait_for(runtime.pause_background(), 2)
        assert task.done()
        task.result()
    finally:
        task.cancel()
        await runtime.close()


@pytest.mark.asyncio
async def test_waiting_for_resource_lock_is_cancel_safe(tmp_path):
    runtime = DeploymentRuntime(tmp_path, "app", "v1")
    await runtime.start()
    try:
        async with resource_lock("session", "same"):
            entered = asyncio.Event()

            async def waiter():
                async with resource_lock("session", "same"):
                    entered.set()

            task = asyncio.create_task(waiter())
            await asyncio.sleep(0.05)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert not entered.is_set()
        async with resource_lock("session", "same"):
            pass
    finally:
        await runtime.close()
