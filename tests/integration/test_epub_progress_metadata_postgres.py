"""Real PostgreSQL publication guard for oversized EPUB provider metadata."""

import asyncio
import threading
import uuid

import pytest

from tests.helpers.postgres import postgres_test_url
from fastapi import HTTPException
from sqlalchemy import select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.services.content.core import content_progress_service as service
from app.services.content.core.content_payloads import get_source_item_content

pytestmark = [pytest.mark.integration, pytest.mark.external, pytest.mark.postgres]


@pytest.mark.asyncio
@pytest.mark.parametrize("lookup_kind", ["indexed", "indexed-byte-alias"])
@pytest.mark.parametrize("replace_during_parse", [True, False])
async def test_postgres_oversized_epub_preparation_and_publication_guard(
    monkeypatch, replace_during_parse, lookup_kind
):
    raw = postgres_test_url(required=True)
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(word in (url.database or "").lower() for word in ("test", "rehearsal"))
    schema = "lumora_epub_metadata_" + uuid.uuid4().hex
    admin = create_async_engine(url.set(drivername="postgresql+asyncpg"))
    engine = create_async_engine(
        url.set(drivername="postgresql+asyncpg"),
        pool_size=3,
        max_overflow=0,
        connect_args={
            "server_settings": {"search_path": schema, "statement_timeout": "5000"}
        },
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    entered = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    prepare_task = None
    writer_task = None
    created = False
    source_id = (
        "epub:byte-book@u8:0"
        if lookup_kind == "indexed-byte-alias"
        else "epub:book@u8:0"
    )
    loop_thread = threading.get_ident()

    class Provider:
        def resolve_filename(self, reference):
            assert reference == "byte-book"
            assert engine.pool.checkedout() == 0
            assert threading.get_ident() != loop_thread
            raise AssertionError(
                "Unindexed identities must not scan private provider files"
            )

    from app.services.content_providers import epub_provider

    monkeypatch.setattr(epub_provider, "EpubProvider", Provider)

    def parse(identity):
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(5)
        return service.ContentUnitProgressMetadata(
            canonical_source_id=source_id, progress_unit="sentence", total=3
        )

    monkeypatch.setattr(service, "_parse_oversized_epub_metadata", parse)
    identity = {
        "user_id": "owner",
        "source_type": "epub",
        "source_id": source_id,
    }
    try:
        async with admin.begin() as connection:
            await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
            created = True
        async with engine.begin() as connection:
            for model in (ContentSource, SourceItem, SourceItemUnit, LibraryEntry):
                await connection.run_sync(model.__table__.create)
        async with sessions() as seed:
            source = ContentSource(
                source_id="builtin:reading:local",
                source_type="reading",
                title="Library",
                status="active",
            )
            seed.add(source)
            await seed.flush()
            item = SourceItem(
                source_db_id=source.id,
                item_id="book",
                title="Book",
                item_type="book",
                status="active",
                detail_json={
                    "local_book_id": "book",
                    "source_format": "epub",
                    "index_status": "too_many_units",
                    "epub_filename": "local-cache/book.epub",
                    "indexed_epub_book_id": "byte-book"
                    if lookup_kind == "indexed-byte-alias"
                    else "book",
                },
            )
            seed.add(item)
            await seed.flush()
            seed.add(LibraryEntry(user_id="owner", source_item_id=item.id))
            await seed.commit()
            item_id = item.id
        prepare_task = asyncio.create_task(
            service.prepare_epub_progress_metadata(sessions, **identity)
        )
        await asyncio.wait_for(entered.wait(), 3)
        assert engine.pool.checkedout() == 0
        async with sessions() as concurrent:
            assert await asyncio.wait_for(concurrent.scalar(text("SELECT 1")), 1) == 1
            if replace_during_parse:
                await concurrent.execute(
                    update(SourceItem)
                    .where(SourceItem.id == item_id)
                    .values(checksum="replacement")
                )
                await concurrent.commit()
        release.set()
        prepared = await prepare_task
        async with sessions() as publication:
            if replace_during_parse:
                with pytest.raises(HTTPException) as error:
                    await service.resolve_content_unit_progress_metadata(
                        publication, **identity, prepared_epub=prepared
                    )
                assert error.value.status_code == 409
            else:
                metadata = await service.resolve_content_unit_progress_metadata(
                    publication, **identity, prepared_epub=prepared
                )
                assert metadata.total == 3
                writer_pid = loop.create_future()

                async def replace():
                    async with sessions() as writer:
                        writer_pid.set_result(
                            await writer.scalar(text("SELECT pg_backend_pid()"))
                        )
                        await writer.execute(
                            update(SourceItem)
                            .where(SourceItem.id == item_id)
                            .values(checksum="replacement")
                        )
                        await writer.commit()

                writer_task = asyncio.create_task(replace())
                pid = await asyncio.wait_for(writer_pid, 2)
                async with asyncio.timeout(3):
                    while True:
                        async with sessions() as observer:
                            waiting = await observer.scalar(
                                text(
                                    "SELECT wait_event_type FROM pg_stat_activity WHERE pid=:pid"
                                ),
                                {"pid": pid},
                            )
                        if waiting == "Lock":
                            break
                        if writer_task.done():
                            await writer_task
                            pytest.fail(
                                "Index replacement was not fenced by publication"
                            )
                        await asyncio.sleep(0.01)
                await publication.commit()
                await asyncio.wait_for(writer_task, 2)
        async with sessions() as verification:
            assert (
                await verification.scalar(select(SourceItem.checksum)) == "replacement"
            )
    finally:
        release.set()
        for task in (prepare_task, writer_task):
            if task and not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        await engine.dispose()
        if created:
            async with admin.begin() as connection:
                await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("with_cover", [True, False])
async def test_postgres_parallel_materialization_is_idempotent(monkeypatch, with_cover):
    from app.services.content.subscription import (
        source_subscription_service as subscriptions,
    )
    from tests.integration.test_reading_progress_replay_postgres import rehearsal

    loop = asyncio.get_running_loop()
    loop_thread = threading.get_ident()
    both_preparing = asyncio.Event()
    release = threading.Event()
    lock = threading.Lock()
    entered = []
    bumps = []
    tasks = []
    cover = (
        subscriptions.LocalBookCoverResult(
            cover_url="/api/content/asset?source_id=local-book:book:0&path=cover.jpg",
            metadata={"revision": "same-bytes"},
        )
        if with_cover
        else None
    )

    def prepare(plan):
        assert threading.get_ident() != loop_thread
        with lock:
            entered.append(plan)
            if len(entered) == 2:
                loop.call_soon_threadsafe(both_preparing.set)
        assert release.wait(5)
        return subscriptions.PreparedLocalBookEpub(
            filename="local-cache/book.epub", cover=cover
        )

    async def bump(*args):
        bumps.append(args)
        return len(bumps)

    monkeypatch.setattr(subscriptions, "prepare_local_book_epub", prepare)
    monkeypatch.setattr(subscriptions.cache_service, "bump_version", bump)
    async with rehearsal() as (sessions, item_id):
        async with sessions() as db:
            plan = subscriptions.local_book_epub_materialization(
                await get_source_item_content(db, item_id)
            )
        try:
            tasks = [
                asyncio.create_task(
                    subscriptions.materialize_local_book_epub_in_sessions(
                        sessions, plan, user_id="owner"
                    )
                )
                for _ in range(2)
            ]
            await asyncio.wait_for(both_preparing.wait(), 3)
            assert entered == [plan, plan]
            assert sessions.kw["bind"].pool.checkedout() == 0
            release.set()
            assert await asyncio.wait_for(asyncio.gather(*tasks), 5) == [
                "local-cache/book.epub",
                "local-cache/book.epub",
            ]
            assert bumps == [("content", "owner")]
            async with sessions() as db:
                item = await get_source_item_content(db, item_id)
                assert item.detail_json["metadata_status"] == "ready"
                if cover:
                    assert item.cover_url == cover.cover_url
                    assert item.detail_json["cover"] == cover.metadata
        finally:
            release.set()
            await asyncio.gather(*tasks, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("replace_during_prepare", [True, False])
async def test_postgres_materialization_rechecks_and_fences_publication(
    monkeypatch, replace_during_prepare
):
    from app.services.content.subscription import (
        source_subscription_service as subscriptions,
    )
    from app.services.core.observability import ApplicationError

    # Reuse the existing owned Reading schema/identity fixture, not its mocked
    # behavior: all lock observation and competing updates below use PostgreSQL.
    from tests.integration.test_reading_progress_replay_postgres import rehearsal

    entered = asyncio.Event()
    release_prepare = threading.Event()
    publication_ready = asyncio.Event()
    release_commit = asyncio.Event()
    loop = asyncio.get_running_loop()
    task = None
    writer_task = None
    bumps = []

    def prepare(plan):
        loop.call_soon_threadsafe(entered.set)
        assert release_prepare.wait(5)
        return subscriptions.PreparedLocalBookEpub(filename="local-cache/book.epub")

    async def bump(*args):
        bumps.append(args)
        return len(bumps)

    class PublicationSession(AsyncSession):
        async def commit(self):
            publication_ready.set()
            await release_commit.wait()
            await super().commit()

    monkeypatch.setattr(subscriptions, "prepare_local_book_epub", prepare)
    monkeypatch.setattr(subscriptions.cache_service, "bump_version", bump)
    async with rehearsal() as (sessions, item_id):
        async with sessions() as db:
            plan = subscriptions.local_book_epub_materialization(
                await get_source_item_content(db, item_id)
            )
            engine = db.bind
        publication_sessions = async_sessionmaker(
            engine, class_=PublicationSession, expire_on_commit=False
        )
        try:
            task = asyncio.create_task(
                subscriptions.materialize_local_book_epub_in_sessions(
                    publication_sessions, plan, user_id="owner"
                )
            )
            await asyncio.wait_for(entered.wait(), 3)
            assert engine.pool.checkedout() == 0
            async with sessions() as concurrent:
                assert (
                    await asyncio.wait_for(concurrent.scalar(text("SELECT 1")), 1) == 1
                )
                if replace_during_prepare:
                    await concurrent.execute(
                        update(SourceItem)
                        .where(SourceItem.id == item_id)
                        .values(checksum="replacement")
                    )
                    await concurrent.commit()
            release_prepare.set()
            if replace_during_prepare:
                with pytest.raises(ApplicationError) as error:
                    await task
                assert error.value.status_code == 409
                assert not publication_ready.is_set()
                assert bumps == []
            else:
                await asyncio.wait_for(publication_ready.wait(), 3)
                writer_pid = loop.create_future()

                async def replace():
                    async with sessions() as writer:
                        writer_pid.set_result(
                            await writer.scalar(text("SELECT pg_backend_pid()"))
                        )
                        await writer.execute(
                            update(SourceItem)
                            .where(SourceItem.id == item_id)
                            .values(checksum="replacement")
                        )
                        await writer.commit()

                writer_task = asyncio.create_task(replace())
                pid = await asyncio.wait_for(writer_pid, 2)
                async with asyncio.timeout(3):
                    while True:
                        async with sessions() as observer:
                            waiting = await observer.scalar(
                                text(
                                    "SELECT wait_event_type FROM pg_stat_activity WHERE pid=:pid"
                                ),
                                {"pid": pid},
                            )
                        if waiting == "Lock":
                            break
                        if writer_task.done():
                            await writer_task
                            pytest.fail(
                                "Materialization publication did not fence the index writer"
                            )
                        await asyncio.sleep(0.01)
                release_commit.set()
                assert await task == "local-cache/book.epub"
                await asyncio.wait_for(writer_task, 2)
                assert bumps == [("content", "owner")]
            async with sessions() as verification:
                item = await get_source_item_content(verification, item_id)
                assert item.checksum == "replacement"
                assert item.detail_json.get("metadata_status") == (
                    None if replace_during_prepare else "ready"
                )
        finally:
            release_prepare.set()
            release_commit.set()
            for running in (task, writer_task):
                if running and not running.done():
                    running.cancel()
                    await asyncio.gather(running, return_exceptions=True)
