import asyncio

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.db import Base
from app.db.pragmas import install_sqlite_pragmas
from app.models.orm import ContentSource, SourceItem
from app.services.content.core.pdf_revision_mutation import lock_pdf_source_item


async def _sqlite_pdf_source_factory(tmp_path):
    database_url = f"sqlite+aiosqlite:///{tmp_path / 'pdf-revision-lock.sqlite'}"
    engine = create_async_engine(database_url)
    install_sqlite_pragmas(engine, database_url=database_url, busy_timeout_ms=2_000)
    async with engine.begin() as connection:
        await connection.run_sync(
            lambda sync_connection: Base.metadata.create_all(
                sync_connection,
                tables=[ContentSource.__table__, SourceItem.__table__],
            )
        )
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with sessions() as db:
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Reading",
            status="active",
            detail_json={"provider": "builtin_local"},
        )
        db.add(source)
        await db.flush()
        item = SourceItem(
            source_db_id=source.id,
            item_id="pdf-book",
            title="PDF Book",
            item_type="book",
            checksum=f"sha256:{'a' * 64}",
            status="active",
            detail_json={"source_format": "pdf"},
            capabilities_json={},
            resources_json={},
        )
        db.add(item)
        await db.commit()
        item_id = item.id
    return engine, sessions, item_id


@pytest.mark.asyncio
async def test_sqlite_pdf_revision_lock_blocks_source_replacement_until_commit(
    tmp_path,
):
    engine, sessions, item_id = await _sqlite_pdf_source_factory(tmp_path)
    replacement_started = asyncio.Event()
    replacement_finished = asyncio.Event()
    next_revision = f"sha256:{'b' * 64}"

    async def replace_source() -> None:
        async with sessions() as replacement_db:
            replacement_started.set()
            await replacement_db.execute(
                update(SourceItem)
                .where(SourceItem.id == item_id)
                .values(checksum=next_revision)
            )
            await replacement_db.commit()
            replacement_finished.set()

    try:
        async with sessions() as mutation_db:
            before = await mutation_db.scalar(
                select(SourceItem.updated_at).where(SourceItem.id == item_id)
            )
            locked = await lock_pdf_source_item(
                mutation_db,
                source_item_id=item_id,
            )
            assert locked is not None
            assert locked.checksum == f"sha256:{'a' * 64}"
            task = asyncio.create_task(replace_source())
            await asyncio.wait_for(replacement_started.wait(), timeout=1)
            await asyncio.sleep(0.05)
            assert not replacement_finished.is_set()
            assert locked.updated_at == before
            await mutation_db.commit()
        await asyncio.wait_for(task, timeout=2)

        async with sessions() as verify_db:
            assert (
                await verify_db.scalar(
                    select(SourceItem.checksum).where(SourceItem.id == item_id)
                )
                == next_revision
            )
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_sqlite_pdf_revision_lock_reloads_replacement_that_committed_first(
    tmp_path,
):
    engine, sessions, item_id = await _sqlite_pdf_source_factory(tmp_path)
    next_revision = f"sha256:{'c' * 64}"

    try:
        async with sessions() as replacement_db:
            await replacement_db.execute(
                update(SourceItem)
                .where(SourceItem.id == item_id)
                .values(checksum=next_revision)
            )

            async def lock_after_replacement() -> str | None:
                async with sessions() as mutation_db:
                    locked = await lock_pdf_source_item(
                        mutation_db,
                        source_item_id=item_id,
                    )
                    revision = locked.checksum if locked is not None else None
                    await mutation_db.rollback()
                    return revision

            task = asyncio.create_task(lock_after_replacement())
            await asyncio.sleep(0.05)
            assert not task.done()
            await replacement_db.commit()

        assert await asyncio.wait_for(task, timeout=2) == next_revision
    finally:
        await engine.dispose()
