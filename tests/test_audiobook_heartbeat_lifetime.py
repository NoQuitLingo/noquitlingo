# ruff: noqa: F811 -- shared real SQL/job fixture
"""A heartbeat owns provisional SQLite initialization through cancellation drain."""

import asyncio
import sqlite3
from threading import Event

import aiosqlite
import pytest

from app.services.content.audiobook import audiobook_transcription_service as module
from tests.test_audiobook_transcription_jobs import target  # noqa: F401


@pytest.mark.asyncio
@pytest.mark.parametrize("late_error", [False, True])
async def test_cancel_drains_heartbeat_connect_before_releasing_job(
    target, audiobook_transcription_service, monkeypatch, late_error
):
    service = audiobook_transcription_service
    monkeypatch.setattr(module, "HEARTBEAT_SECONDS", 0.001)
    blocker = service.limiter.try_reserve()
    await blocker.wait_for_start()
    accepted = await service.accept(target, "u")
    # Force the heartbeat to initialize another physical connection, exercising
    # the real connect hook rather than a fake sleep in an established session.
    held = await service.session_factory.kw["bind"].connect()
    loop = asyncio.get_running_loop()
    entered, finalization_done = asyncio.Event(), asyncio.Event()
    release, worker_returned = Event(), Event()
    raw_connections = []
    execute_original = aiosqlite.Connection._execute
    fail_original = service._fail

    async def execute(connection, function, *args, **kwargs):
        if args and args[0] == "SELECT sqlite_version()" and not raw_connections:
            raw_connections.append(connection)

            def blocked_sql(*values, **options):
                loop.call_soon_threadsafe(entered.set)
                assert release.wait(10), "test did not release the SQLite worker"
                try:
                    if late_error:
                        raise sqlite3.OperationalError(
                            "synthetic late connection error"
                        )
                    return function(*values, **options)
                finally:
                    worker_returned.set()

            return await execute_original(connection, blocked_sql, *args, **kwargs)
        return await execute_original(connection, function, *args, **kwargs)

    async def fail(*args, **kwargs):
        try:
            return await fail_original(*args, **kwargs)
        finally:
            finalization_done.set()

    monkeypatch.setattr(aiosqlite.Connection, "_execute", execute)
    monkeypatch.setattr(service, "_fail", fail)
    task = asyncio.create_task(service.run(accepted, target, None))
    try:
        await asyncio.wait_for(entered.wait(), 5)
        task.cancel()
        await asyncio.wait_for(finalization_done.wait(), 5)
        # A coroutine-only shutdown falsely returns cancellation here, while the
        # initializing worker remains outside pool disposal. No pending-task
        # sweep at loop teardown can recover that lost physical ownership.
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(asyncio.shield(task), 0.05)
        assert not worker_returned.is_set()
        assert service.limiter.reserved_count == 2
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 5)
        assert worker_returned.is_set()
        assert service.limiter.reserved_count == 1
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        # A deliberately regressed implementation must fail the assertion without
        # leaving its orphan thread to corrupt unrelated tests afterward.
        for connection in raw_connections:
            if connection._connection is not None:
                await connection.close()
        await held.close()
        await blocker.release()
