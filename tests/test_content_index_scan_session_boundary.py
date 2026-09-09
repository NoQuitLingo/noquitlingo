"""Catalog and track scans must not occupy the Local-Only business writer."""

import asyncio
import threading

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.db import Base
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.orm import ContentIndexState, SourceItem, SourceItemUnit
from app.services.content.audiobook import audiobook_content_indexer
from app.services.content.comic import comic_content_indexer
from app.services.content.index import content_index_service


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "slow_phase", ["comic-catalog", "audiobook-catalog", "audiobook-tracks"]
)
async def test_index_scan_releases_real_sqlite_before_file_work(
    tmp_path, monkeypatch, slow_phase
):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'business.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    entered = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    event_loop_thread = threading.get_ident()

    def pause(phase):
        assert threading.get_ident() != event_loop_thread
        if phase == slow_phase:
            loop.call_soon_threadsafe(entered.set)
            assert release.wait(5), "test must release its owned scanner"

    class ComicProvider:
        def list_books(self):
            pause("comic-catalog")
            return [{"id": "fixture-comic", "title": "Fixture", "page_count": 1}]

    class AudiobookProvider:
        def list_audiobooks(self):
            pause("audiobook-catalog")
            return [{"id": "fixture-audiobook", "title": "Fixture"}]

        def get_tracks(self, book_id):
            assert book_id == "fixture-audiobook"
            pause("audiobook-tracks")
            return [{"index": 0, "title": "Track", "start_time": 0, "end_time": 60}]

    monkeypatch.setattr(comic_content_indexer, "ComicProvider", ComicProvider)
    monkeypatch.setattr(
        audiobook_content_indexer, "AudiobookProvider", AudiobookProvider
    )
    monkeypatch.setattr(content_index_service, "AsyncSessionLocal", sessions)
    task = None
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        scope = "visual-reading" if slow_phase == "comic-catalog" else "audiobook"
        task = asyncio.create_task(
            content_index_service._run_indexer_in_new_session(scope, generation=1)
        )
        await asyncio.wait_for(entered.wait(), timeout=3)
        try:
            async with sessions() as unrelated:
                assert (
                    await asyncio.wait_for(
                        unrelated.scalar(text("SELECT 1")), timeout=1
                    )
                    == 1
                )
            assert engine.pool.checkedout() == 0
        finally:
            release.set()
            result = await task
        assert result["indexed_items"] == 1
        assert result["indexed_units"] == 1
        async with sessions() as verification:
            assert (
                await verification.scalars(select(SourceItem))
            ).one().status == "active"
            unit = (await verification.scalars(select(SourceItemUnit))).one()
            assert unit.indexed_generation == 1
            assert unit.progress_total == (1 if scope == "visual-reading" else 60)
            assert await verification.scalar(text("PRAGMA quick_check")) == "ok"
            assert (
                await verification.execute(text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        release.set()
        if task and not task.done():
            await task
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["visual-reading", "audiobook"])
async def test_failed_scan_never_opens_publication_session(monkeypatch, scope):
    class FailingProvider:
        def list_books(self):
            raise OSError("controlled scan failure")

        list_audiobooks = list_books

    def forbidden_session():
        pytest.fail("a failed scan must not open a publication session")

    monkeypatch.setattr(comic_content_indexer, "ComicProvider", FailingProvider)
    monkeypatch.setattr(audiobook_content_indexer, "AudiobookProvider", FailingProvider)
    monkeypatch.setattr(content_index_service, "AsyncSessionLocal", forbidden_session)
    with pytest.raises(OSError, match="controlled scan failure"):
        await content_index_service._run_indexer_in_new_session(scope, generation=1)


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
