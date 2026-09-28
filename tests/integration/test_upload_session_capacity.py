# ruff: noqa: F811 -- shared SQLite/PostgreSQL × local/S3 fixture
"""Durable resumable input shares capacity with preparation/materialization."""

import asyncio
from datetime import timedelta
import threading

from app.core.datetime_utils import utc_now

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_upload_orm import ContentUploadSession
from app.models.content.content_upload_schemas import ContentUploadSessionCreate
from app.services.content.upload.module import ContentUploadModuleError
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


async def create(owner, *, size=800, user="alice"):
    return await owner.create_session(
        user_id=user,
        request=ContentUploadSessionCreate(
            content_kind="audiobook",
            input_kind="file",
            name="Private picker name",
            files=[{"relative_path": "1.wav", "size_bytes": size}],
        ),
    )


async def append(owner, session, payload, offset=0):
    return await owner.append_session_chunk(
        user_id="alice",
        session_id=session.session_id,
        file_id=session.files[0].file_id,
        offset=offset,
        payload=payload,
    )


@pytest.mark.asyncio
async def test_session_reserves_declared_capacity_across_chunks_restart_and_cancel(
    audio,
):
    audio.budget.total_bytes = 1024
    session = await create(audio.module)
    assert audio.budget.used_bytes == 800
    with pytest.raises(ContentUploadModuleError) as error:
        await create(audio.module, size=300, user="bob")
    assert error.value.code == "content_upload.insufficient_storage"
    assert error.value.status_code == 507
    assert audio.store.session_ids() == {session.session_id}
    await append(audio.module, session, b"a" * 100)
    assert audio.budget.used_bytes == 800
    await audio.module.shutdown()
    assert audio.budget.used_bytes == 0
    restarted = audio.owner()
    assert await restarted.resume_pending() == 0  # Receiving, never schedules a parser.
    assert audio.budget.used_bytes == 800
    with pytest.raises(ContentUploadModuleError):
        await create(restarted, size=300)
    await append(restarted, session, b"b" * 100, offset=100)
    await restarted.cancel_session(user_id="alice", session_id=session.session_id)
    assert audio.budget.used_bytes == 0 and not audio.store.session_ids()


@pytest.mark.asyncio
@pytest.mark.parametrize("committed", [False, True])
async def test_ambiguous_chunk_commit_never_erases_durable_bytes(
    audio, monkeypatch, committed
):
    session = await create(audio.module)
    original = AsyncSession.commit

    async def lost_ack(db):
        if committed:
            await original(db)
        raise RuntimeError("injected lost commit acknowledgement")

    monkeypatch.setattr(AsyncSession, "commit", lost_ack)
    with pytest.raises(RuntimeError, match="injected"):
        await append(audio.module, session, b"a" * 100)
    monkeypatch.setattr(AsyncSession, "commit", original)
    path = audio.store.session_file_path(
        session_id=session.session_id, file_id=session.files[0].file_id
    )
    assert path.read_bytes() == b"a" * 100
    resumed = await audio.module.get_session(
        user_id="alice", session_id=session.session_id
    )
    assert resumed.received_size_bytes == (100 if committed else 0)
    # The durable offset decides whether the surplus is retained or truncated.
    await append(audio.module, session, b"b" * 100, offset=100 if committed else 0)
    assert path.read_bytes() == (b"a" * 100 if committed else b"") + b"b" * 100
    assert audio.budget.used_bytes == 800
    await audio.module.cancel_session(user_id="alice", session_id=session.session_id)
    assert audio.budget.used_bytes == 0


@pytest.mark.asyncio
async def test_cancelled_session_creation_drains_initialization_and_preserves_committed_session(
    audio, monkeypatch
):
    entered, release = threading.Event(), threading.Event()
    original = audio.store.initialize_session

    def paused(**kwargs):
        original(**kwargs)
        entered.set()
        assert release.wait(10)

    monkeypatch.setattr(audio.store, "initialize_session", paused)
    task = asyncio.create_task(create(audio.module))
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        assert not task.done() and audio.budget.used_bytes == 800
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        async with audio.sessions() as db:
            row = await db.scalar(select(ContentUploadSession))
            assert row.status == "receiving"
            session_id = row.id
        assert audio.store.session_ids() == {session_id}
        assert audio.budget.used_bytes == 800
        await audio.module.cancel_session(user_id="alice", session_id=session_id)
        assert audio.budget.used_bytes == 0
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_partial_initialize_failure_releases_capacity_only_after_cleanup(
    audio, monkeypatch
):
    original = audio.store.initialize_session

    def failed(**kwargs):
        original(**kwargs)
        raise RuntimeError("injected partial initialization")

    monkeypatch.setattr(audio.store, "initialize_session", failed)
    with pytest.raises(RuntimeError, match="partial initialization"):
        await create(audio.module)
    assert audio.budget.used_bytes == 0
    assert not audio.store.session_ids()
    async with audio.sessions() as db:
        assert await db.scalar(select(ContentUploadSession)) is None


@pytest.mark.asyncio
async def test_lost_create_commit_ack_keeps_discoverable_session_and_reservation(
    audio, monkeypatch
):
    original = AsyncSession.commit

    async def lost_ack(db):
        await original(db)
        raise RuntimeError("injected lost create acknowledgement")

    monkeypatch.setattr(AsyncSession, "commit", lost_ack)
    with pytest.raises(RuntimeError, match="injected"):
        await create(audio.module)
    monkeypatch.setattr(AsyncSession, "commit", original)
    assert audio.budget.used_bytes == 800
    active = await audio.module.list_active_sessions(user_id="alice")
    assert len(active.items) == 1
    assert audio.store.session_ids() == {active.items[0].session_id}
    await audio.module.cancel_session(
        user_id="alice", session_id=active.items[0].session_id
    )
    assert audio.budget.used_bytes == 0


@pytest.mark.asyncio
async def test_cancelled_completion_still_schedules_its_committed_winner(
    audio, monkeypatch
):
    session = await create(audio.module, size=100)
    await append(audio.module, session, b"a" * 100)
    original = AsyncSession.commit
    entered, release = asyncio.Event(), asyncio.Event()
    scheduled = []

    async def pause_after_commit(db):
        await original(db)
        entered.set()
        await release.wait()

    monkeypatch.setattr(AsyncSession, "commit", pause_after_commit)
    monkeypatch.setattr(
        audio.module, "_schedule_session", lambda value: scheduled.append(value)
    )
    task = asyncio.create_task(
        audio.module.complete_session(user_id="alice", session_id=session.session_id)
    )
    try:
        await asyncio.wait_for(entered.wait(), 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert scheduled == [session.session_id]
        assert audio.budget.used_bytes == 100
        await audio.module.complete_session(
            user_id="alice", session_id=session.session_id
        )
        assert scheduled == [session.session_id]
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_expiry_rechecks_after_waiting_for_session_mutation(audio):
    session = await create(audio.module)
    async with audio.sessions() as db:
        row = await db.get(ContentUploadSession, session.session_id)
        row.expires_at = utc_now() - timedelta(seconds=1)
        await db.commit()
    lock = audio.module._session_mutation_locks.setdefault(
        session.session_id, asyncio.Lock()
    )
    await lock.acquire()
    task = asyncio.create_task(audio.module._expire_overdue_sessions())
    try:
        # Wait for expiry's candidate query to finish and its mutation-lock wait.
        for _ in range(100):
            if lock._waiters:
                break
            await asyncio.sleep(0.01)
        assert lock._waiters
        async with audio.sessions() as db:
            row = await db.get(ContentUploadSession, session.session_id)
            row.expires_at = utc_now() + timedelta(hours=1)
            await db.commit()
        lock.release()
        assert await asyncio.wait_for(task, 5) == 0
        assert audio.store.session_ids() == {session.session_id}
        assert audio.budget.used_bytes == 800
        await audio.module.cancel_session(
            user_id="alice", session_id=session.session_id
        )
    finally:
        if lock.locked():
            lock.release()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_failed_intake_cleanup_holds_capacity_until_actual_removal(
    audio, monkeypatch
):
    session = await create(audio.module)
    original = audio.store.delete_session

    def fail(*args):
        raise OSError("injected unlink failure")

    monkeypatch.setattr(audio.store, "delete_session", fail)
    with pytest.raises(OSError):
        await audio.module.cancel_session(
            user_id="alice", session_id=session.session_id
        )
    assert audio.budget.used_bytes == 800
    assert audio.store.session_ids() == {session.session_id}
    monkeypatch.setattr(audio.store, "delete_session", original)
    await audio.module.cancel_session(user_id="alice", session_id=session.session_id)
    assert audio.budget.used_bytes == 0


@pytest.mark.asyncio
async def test_reduced_budget_on_restart_preserves_received_input_and_fails_closed(
    audio,
):
    session = await create(audio.module)
    await append(audio.module, session, b"a" * 100)
    await audio.module.shutdown()
    audio.budget.total_bytes = 799
    from app.services.core.managed_storage import StorageError

    with pytest.raises(StorageError, match="storage.capacity_exhausted"):
        await audio.owner().resume_pending()
    assert audio.store.session_ids() == {session.session_id}
    async with audio.sessions() as db:
        row = await db.get(ContentUploadSession, session.session_id)
        assert row.status == "receiving" and row.received_size_bytes == 100
