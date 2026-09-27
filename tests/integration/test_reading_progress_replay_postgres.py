"""Real PostgreSQL contracts; explicit loopback rehearsal database required."""

import asyncio
import os
import uuid
from contextlib import asynccontextmanager

import pytest
from sqlalchemy import select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.models.content.content_schemas import (
    ContentAnchor,
    ReadingProgressReplayRequest,
)
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core import content_progress_replay_service as replay_service
from app.services.content.core import content_progress_service as progress_service
from app.services.content.core.content_progress_resolution_service import (
    resolve_reading_progress,
)
from app.services.content.core.content_publication_guard import lock_content_publication
from app.services.core.observability import ApplicationError

pytestmark = [pytest.mark.integration, pytest.mark.external]
SOURCE_ID = "epub:book@u8:0"


@asynccontextmanager
async def rehearsal():
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "")
    if not raw:
        pytest.fail("Explicit LUMORA_TEST_POSTGRES_URL is required for this rehearsal")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(word in (url.database or "").lower() for word in ("test", "rehearsal"))
    schema = "lumora_replay_" + uuid.uuid4().hex
    admin = create_async_engine(url.set(drivername="postgresql+asyncpg"))
    async with admin.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(
        url.set(drivername="postgresql+asyncpg"),
        pool_size=4,
        max_overflow=0,
        connect_args={
            "server_settings": {"search_path": schema, "statement_timeout": "5000"}
        },
    )
    factory = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    try:
        async with engine.begin() as connection:
            for model in (
                ContentSource,
                SourceItem,
                LibraryEntry,
                SourceItemUnit,
                ContentProgress,
                ContentProgressCursor,
            ):
                await connection.run_sync(model.__table__.create)
        async with factory() as db:
            source = ContentSource(
                source_id="builtin:reading:local",
                source_type="reading",
                title="Library",
                status="active",
            )
            db.add(source)
            await db.flush()
            item = SourceItem(
                source_db_id=source.id,
                item_id="book",
                title="Book",
                item_type="book",
                status="active",
                active_epub_artifact_key="a" * 64,
                detail_json={
                    "source_format": "epub",
                    "local_book_id": "book",
                    "indexed_epub_book_id": "book",
                },
            )
            db.add(item)
            await db.flush()
            db.add(LibraryEntry(user_id="owner", source_item_id=item.id))
            db.add(
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id=SOURCE_ID,
                    source_type="epub",
                    unit_index=0,
                    title="Chapter",
                    progress_unit="sentence",
                    progress_total=100,
                    status="active",
                    indexed_generation=1,
                    detail_json={"artifact_key": "a" * 64},
                )
            )
            await db.commit()
            item_id = item.id
        yield factory, item_id
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


async def basis(factory):
    async with factory() as db:
        resolution = await resolve_reading_progress(
            db,
            user_id="owner",
            source_type="epub",
            source_id=SOURCE_ID,
            anchor=ContentAnchor(kind="sentence", index=30),
        )
    return ReadingProgressReplayRequest(
        source_type="epub",
        source_id=SOURCE_ID,
        anchor=resolution.anchor,
        content_version=resolution.content_version,
        progress_version=resolution.progress_version,
    )


async def replay(factory, request):
    async with factory() as db:
        return await replay_service.replay_reading_progress(
            db, user_id="owner", request=request
        )


@pytest.mark.asyncio
async def test_postgres_concurrent_same_receipt_has_one_effect_and_idempotent_ack():
    async with rehearsal() as (factory, _):
        request = await basis(factory)
        first, second = await asyncio.gather(
            replay(factory, request), replay(factory, request)
        )
        assert first == second
        assert first.anchor.index == 30
        async with factory() as db:
            assert len((await db.scalars(select(ContentProgress))).all()) == 1
            assert len((await db.scalars(select(ContentProgressCursor))).all()) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("existing", [False, True])
async def test_postgres_cas_rejects_normal_write_after_resolution(
    existing, monkeypatch
):
    async with rehearsal() as (factory, _):
        if existing:
            async with factory() as db:
                await progress_service.save_content_progress(
                    db,
                    user_id="owner",
                    source_type="epub",
                    source_id=SOURCE_ID,
                    anchor=ContentAnchor(kind="sentence", index=5),
                )
        request = await basis(factory)
        observed = asyncio.Event()
        release = asyncio.Event()
        original = replay_service.resolve_reading_progress_state

        async def paused(*args, **kwargs):
            result = await original(*args, **kwargs)
            observed.set()
            await asyncio.wait_for(release.wait(), timeout=5)
            return result

        monkeypatch.setattr(replay_service, "resolve_reading_progress_state", paused)
        task = asyncio.create_task(replay(factory, request))
        try:
            await asyncio.wait_for(observed.wait(), timeout=3)
            async with factory() as db:
                await progress_service.save_content_progress(
                    db,
                    user_id="owner",
                    source_type="epub",
                    source_id=SOURCE_ID,
                    anchor=ContentAnchor(kind="sentence", index=75),
                )
            release.set()
            with pytest.raises(ApplicationError) as error:
                await asyncio.wait_for(task, timeout=3)
            assert error.value.status_code == 409
            async with factory() as db:
                assert (await db.scalar(select(ContentProgress))).anchor_index == 75
                assert (
                    await db.scalar(select(ContentProgressCursor))
                ).position_seconds == 76
        finally:
            release.set()
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_postgres_replay_waits_for_publication_and_rechecks_artifact():
    async with rehearsal() as (factory, item_id):
        request = await basis(factory)
        async with factory() as publisher:
            item = await lock_content_publication(publisher, item_id)
            task = asyncio.create_task(replay(factory, request))
            try:
                # Assert an actual PostgreSQL lock wait, not a guessed sleep.
                async def waiting():
                    async with factory() as observer:
                        for _ in range(100):
                            count = await observer.scalar(
                                text(
                                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                                    "AND wait_event_type = 'Lock' AND query LIKE '%source_items%'"
                                )
                            )
                            if count:
                                return
                            await observer.rollback()
                            await asyncio.sleep(0.01)
                    raise AssertionError("Replay never waited on the publication lock")

                await asyncio.wait_for(waiting(), timeout=3)
                assert not task.done()
                item.active_epub_artifact_key = "b" * 64
                await publisher.execute(
                    update(SourceItemUnit).values(
                        detail_json={"artifact_key": "b" * 64}
                    )
                )
                await publisher.commit()
                with pytest.raises(ApplicationError) as error:
                    await asyncio.wait_for(task, timeout=3)
                assert error.value.status_code == 409
                async with factory() as db:
                    assert await db.scalar(select(ContentProgress)) is None
            finally:
                await publisher.rollback()
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)
