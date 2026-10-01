"""Managed index delegation releases SQL and retains drained task ownership."""

import asyncio
from contextlib import asynccontextmanager
import threading
from types import SimpleNamespace

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.orm import ContentIndexState, SourceItem
from app.services.content.audiobook import audiobook_content_indexer
from app.services.content.comic import comic_content_indexer
from app.services.content.index.content_index_coordinator import CONTENT_INDEX_FAILURE
from app.services.content.index.content_index_service import ContentIndexService
from app.services.core.storage_work import StorageWork


@pytest.fixture
async def index_database(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'business.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(ContentIndexState.__table__.create)
    assert engine.pool.size() == 1
    try:
        yield engine, sessions
    finally:
        await engine.dispose()


def index_config():
    return SimpleNamespace(
        CONTENT_INDEX_STARTUP_PREWARM_ENABLED=False,
        CONTENT_INDEX_STARTUP_DELAY_SECONDS=0,
        CONTENT_INDEX_SCAN_INTERVAL_SECONDS=0,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["reading", "visual-reading", "audiobook"])
async def test_managed_work_releases_real_sqlite_writer(index_database, scope):
    engine, sessions = index_database
    entered = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    event_loop_thread = threading.get_ident()
    work = StorageWork(workers=1)

    def prepare():
        assert threading.get_ident() != event_loop_thread
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(5), "test must release its owned preparation"

    async def rebuild(*, scope):
        async with sessions() as db:
            assert await db.scalar(select(ContentIndexState.generation)) == 1
        await work.run(prepare)
        return {"rebuilt": 1, "failed": 0}

    service = ContentIndexService(
        sessions, SimpleNamespace(run=rebuild), index_config()
    )
    task = asyncio.create_task(
        service.refresh(scope=scope, wait=True, user_id="reader")
    )
    try:
        await asyncio.wait_for(entered.wait(), timeout=3)
        assert engine.pool.checkedout() == 0
        async with sessions() as unrelated:
            assert (
                await asyncio.wait_for(unrelated.scalar(text("SELECT 1")), timeout=1)
                == 1
            )
        assert engine.pool.checkedout() == 0
        release.set()
        assert (await task)["results"][scope] == {"status": "completed"}
        async with sessions() as db:
            state = (await db.scalars(select(ContentIndexState))).one()
            assert state.status == "idle"
            assert state.stats_json == {"rebuilt": 1, "failed": 0}
            assert await db.scalar(text("PRAGMA quick_check")) == "ok"
    finally:
        release.set()
        await service.aclose()
        await asyncio.gather(task, return_exceptions=True)
        await work.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("pause_session", [1, 2])
async def test_close_drains_checkout_and_commit_phases_under_repeated_cancel(
    index_database, pause_session
):
    engine, sessions = index_database
    entered = asyncio.Event()
    release = asyncio.Event()
    opens = 0
    interrupted_sessions = []
    rebuild_calls = []

    @asynccontextmanager
    async def paused_sessions():
        nonlocal opens
        async with sessions() as db:
            # Pause after real checkout but before yielding the session to the
            # repository. Direct task cancellation must not abandon this phase.
            assert await db.scalar(text("SELECT 1")) == 1
            opens += 1
            if opens == pause_session:
                entered.set()
                try:
                    await release.wait()
                except asyncio.CancelledError:
                    interrupted_sessions.append(opens)
                    raise
            yield db

    async def rebuild(*, scope):
        rebuild_calls.append(scope)
        return {"rebuilt": 1}

    service = ContentIndexService(
        paused_sessions, SimpleNamespace(run=rebuild), index_config()
    )
    caller = asyncio.create_task(service.refresh(scope="reading", wait=True))
    close = None
    try:
        await asyncio.wait_for(entered.wait(), timeout=3)
        assert engine.pool.checkedout() == 1
        close = asyncio.create_task(service.aclose())
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        close.cancel()
        await asyncio.sleep(0)
        assert not close.done()
        assert not caller.done()
        assert caller.cancelling() == 0
        assert engine.pool.checkedout() == 1
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(close, timeout=3)
        with pytest.raises(asyncio.CancelledError):
            await caller
        assert not interrupted_sessions
        assert rebuild_calls == ([] if pause_session == 1 else ["reading"])
        assert engine.pool.checkedout() == 0
        async with sessions() as db:
            assert await asyncio.wait_for(db.scalar(text("SELECT 1")), timeout=1) == 1
    finally:
        release.set()
        await service.aclose()
        await asyncio.gather(
            *(task for task in (caller, close) if task is not None),
            return_exceptions=True,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["reading", "visual-reading", "audiobook"])
async def test_failed_managed_work_records_only_safe_failure(index_database, scope):
    engine, sessions = index_database

    async def rebuild(*, scope):
        assert engine.pool.checkedout() == 0
        raise OSError("private://provider/key")

    service = ContentIndexService(
        sessions, SimpleNamespace(run=rebuild), index_config()
    )
    try:
        with pytest.raises(OSError):
            await service.refresh(scope=scope, wait=True)
        assert engine.pool.checkedout() == 0
        async with sessions() as db:
            state = (await db.scalars(select(ContentIndexState))).one()
            assert state.status == "failed"
            assert state.last_error == CONTENT_INDEX_FAILURE
            assert not state.stats_json
    finally:
        await service.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["visual-reading", "audiobook"])
async def test_prepared_index_keeps_generation_checked_cleanup(
    db_session, monkeypatch, scope
):
    books = [{"id": "fixture-item", "title": "Fixture", "page_count": 1}]

    class Provider:
        def list_books(self):
            return list(books)

        list_audiobooks = list_books

        def get_tracks(self, book_id):
            return [{"index": 0, "start_time": 0, "end_time": 60}]

    monkeypatch.setattr(comic_content_indexer, "ComicProvider", Provider)
    monkeypatch.setattr(audiobook_content_indexer, "AudiobookProvider", Provider)
    db_session.add(ContentIndexState(scope=scope, generation=1))

    async def publish(generation):
        if scope == "visual-reading":
            return await comic_content_indexer.index_comic_content(
                db_session,
                generation=generation,
                books=await comic_content_indexer.scan_comic_content(),
            )
        return await audiobook_content_indexer.index_audiobook_content(
            db_session,
            generation=generation,
            scan=await audiobook_content_indexer.scan_audiobook_content(),
        )

    assert (await publish(1))["indexed_items"] == 1
    state = (await db_session.scalars(select(ContentIndexState))).one()
    state.generation = 2
    books.clear()
    assert (await publish(1))["stale_items"] == 0
    assert (await db_session.scalars(select(SourceItem))).one().status == "active"
    assert (await publish(2))["stale_items"] == 1
    await db_session.refresh(
        (item := (await db_session.scalars(select(SourceItem))).one())
    )
    assert item.status == "inactive"
