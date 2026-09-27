"""Comic publication ordering on PostgreSQL, never a production database."""

import asyncio
from contextlib import asynccontextmanager
import importlib.util
import os
from pathlib import Path
import uuid

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
from sqlalchemy import select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.datetime_utils import utc_now
from app.models.orm import (
    ContentOcrResultRecord,
    ContentSource,
    LibraryEntry,
    SourceItem,
)
from app.services.content.comic.comic_asset_service import (
    lock_indexed_comic_publication,
)
from app.services.content.comic.comic_content_indexer import (
    BUILTIN_VISUAL_READING_SOURCE_ID,
)
from app.services.content_providers.comic.revision import ComicDocumentRevisionChanged
from app.services.content.core.library_entries import remove_library_entry

pytestmark = [pytest.mark.integration, pytest.mark.external]
REVISION = "sha256:" + "a" * 64
NEXT_REVISION = "sha256:" + "b" * 64


@asynccontextmanager
async def rehearsal():
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "")
    if not raw:
        pytest.fail("Explicit LUMORA_TEST_POSTGRES_URL is required for this rehearsal")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(word in (url.database or "").lower() for word in ("test", "rehearsal"))
    schema = "lumora_comic_" + uuid.uuid4().hex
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
                ContentOcrResultRecord,
            ):
                await connection.run_sync(model.__table__.create)
        async with factory() as db:
            source = ContentSource(
                source_id=BUILTIN_VISUAL_READING_SOURCE_ID,
                source_type="visual-reading",
                title="Comics",
                status="active",
            )
            db.add(source)
            await db.flush()
            item = SourceItem(
                source_db_id=source.id,
                item_id="book",
                title="Book",
                item_type="comic_book",
                status="active",
                detail_json={"filename": "book.cbz", "document_revision": REVISION},
            )
            db.add(item)
            await db.flush()
            item_id = item.id
            db.add(LibraryEntry(user_id="owner", source_item_id=item_id))
            await db.commit()
        yield factory, item_id
    finally:
        await engine.dispose()
        # The exact schema is generated above, not taken from a URL or fixture.
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


async def wait_for_lock(factory, pid):
    async def observe():
        async with factory() as db:
            for _ in range(150):
                waiting = await db.scalar(
                    text(
                        "SELECT wait_event_type = 'Lock' FROM pg_stat_activity "
                        "WHERE pid = :pid AND datname = current_database()"
                    ),
                    {"pid": pid},
                )
                if waiting:
                    return
                # Clear PostgreSQL's transaction-local statistics snapshot.
                await db.rollback()
                await asyncio.sleep(0.01)
        raise AssertionError("Expected connection never entered a PostgreSQL lock wait")

    await asyncio.wait_for(observe(), timeout=3)


async def lock_publication(db):
    await lock_indexed_comic_publication(
        db,
        item_id="book",
        user_id="owner",
        filename="book.cbz",
        document_revision=REVISION,
    )


def result_record():
    return ContentOcrResultRecord(
        user_id="owner",
        source_type="comic",
        source_id="comic:book:0",
        target_kind="page",
        target_id="page:0",
        target_index=0,
        document_revision=REVISION,
        status="ready",
        schema_version="1",
        engine_signature="fixture",
        normalization_signature="fixture",
        result_json={"text": "First revision"},
        generated_at=utc_now(),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change", ["item_deleted", "source_deleted", "replaced", "entry_removed"]
)
async def test_publication_rechecks_change_committed_while_waiting(change):
    async with rehearsal() as (factory, item_id):
        async with factory() as writer, factory() as publisher:
            pid = await publisher.scalar(text("SELECT pg_backend_pid()"))
            if change == "entry_removed":
                await remove_library_entry(writer, user_id="owner", item_id=item_id)
            elif change == "source_deleted":
                await writer.execute(update(ContentSource).values(status="deleted"))
            elif change == "item_deleted":
                await writer.execute(
                    update(SourceItem)
                    .where(SourceItem.id == item_id)
                    .values(status="deleted")
                )
            else:
                await writer.execute(
                    update(SourceItem)
                    .where(SourceItem.id == item_id)
                    .values(
                        detail_json={
                            "filename": "book.cbz",
                            "document_revision": NEXT_REVISION,
                        }
                    )
                )

            async def publish():
                await lock_publication(publisher)
                publisher.add(result_record())
                await publisher.commit()

            task = asyncio.create_task(publish())
            try:
                await wait_for_lock(factory, pid)
                assert not task.done()
                await writer.commit()
                error_type = (
                    ComicDocumentRevisionChanged
                    if change == "replaced"
                    else FileNotFoundError
                )
                with pytest.raises(error_type):
                    await asyncio.wait_for(task, timeout=3)
                await publisher.rollback()
                async with factory() as observer:
                    assert await observer.scalar(select(ContentOcrResultRecord)) is None
            finally:
                await writer.rollback()
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_publication_first_prevents_deletion_until_result_commit():
    async with rehearsal() as (factory, item_id):
        async with factory() as publisher, factory() as remover:
            await lock_publication(publisher)
            publisher.add(result_record())
            pid = await remover.scalar(text("SELECT pg_backend_pid()"))

            async def remove():
                await remover.execute(
                    update(SourceItem)
                    .where(SourceItem.id == item_id)
                    .values(status="deleted")
                )
                await remover.commit()

            task = asyncio.create_task(remove())
            try:
                await wait_for_lock(factory, pid)
                async with factory() as observer:
                    assert await observer.scalar(select(ContentOcrResultRecord)) is None
                await publisher.commit()
                await asyncio.wait_for(task, timeout=3)
                async with factory() as observer:
                    result = await observer.scalar(select(ContentOcrResultRecord))
                    assert result.document_revision == REVISION
                    with pytest.raises(FileNotFoundError):
                        await lock_publication(observer)
            finally:
                await publisher.rollback()
                if not task.done():
                    task.cancel()
                await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_job_revision_migration_round_trip_on_postgres(monkeypatch):
    path = (
        Path(__file__).parents[2]
        / "alembic/versions/a7c1d4e5b906_add_comic_ocr_job_revision.py"
    )
    spec = importlib.util.spec_from_file_location(
        "comic_job_revision_pg_migration", path
    )
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    async with rehearsal() as (factory, _):
        async with factory() as db:
            await db.execute(
                text(
                    "CREATE TABLE content_ocr_jobs (id INTEGER PRIMARY KEY, status TEXT, processed_targets INTEGER)"
                )
            )
            await db.execute(
                text(
                    "INSERT INTO content_ocr_jobs VALUES (1, 'completed', 12), (2, 'failed', 7)"
                )
            )
            connection = await db.connection()

            def migrate(sync_connection, operation):
                monkeypatch.setattr(
                    migration,
                    "op",
                    Operations(MigrationContext.configure(sync_connection)),
                )
                operation()

            await connection.run_sync(migrate, migration.upgrade)
            expected = [(1, "completed", 12, None), (2, "failed", 7, None)]
            assert (
                await db.execute(text("SELECT * FROM content_ocr_jobs ORDER BY id"))
            ).all() == expected
            await connection.run_sync(migrate, migration.downgrade)
            assert (
                await db.execute(text("SELECT * FROM content_ocr_jobs ORDER BY id"))
            ).all() == [(1, "completed", 12), (2, "failed", 7)]
            await connection.run_sync(migrate, migration.upgrade)
            assert (
                await db.execute(text("SELECT * FROM content_ocr_jobs ORDER BY id"))
            ).all() == expected
