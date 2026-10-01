# ruff: noqa: F811 -- shared PostgreSQL/SQLite fixture owner
"""Metadata-only frozen SQL membership for paged history replay."""

from contextlib import ExitStack

import pytest
import pytest_asyncio
from sqlalchemy import (
    Column,
    Integer,
    JSON,
    MetaData,
    Table,
    Text,
    insert,
    null,
    select,
    update,
)

from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_row_inventory,
)
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_reader_sql_transport import ObservedSql

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def inventory_db(library_database):
    engine, sessions = library_database
    table = Table(
        "reader_inventory_values",
        MetaData(),
        Column("id", Integer, primary_key=True),
        Column("owner", Text),
        Column("label", Text),
        Column("payload", JSON),
    )
    async with engine.begin() as connection:
        await connection.run_sync(table.create)
    async with sessions() as db:
        await db.execute(
            insert(table),
            [
                {"id": 1, "owner": "alice", "label": "abcd", "payload": None},
                {"id": 2, "owner": "alice", "label": "abcd", "payload": None},
                {"id": 3, "owner": "bob", "label": "foreign", "payload": None},
            ],
        )
        await db.execute(update(table).values(payload=null()))
        await db.commit()
    return engine, sessions, table


@pytest.mark.asyncio
async def test_inventory_preserves_scope_order_limit_without_giant_payload(
    inventory_db,
):
    engine, sessions, table = inventory_db
    async with sessions() as db:
        await db.execute(
            update(table).where(table.c.id == 2).values(payload=["界🙂"] * 100000)
        )
        await db.commit()
    observed = ObservedSql(sessions)
    cache = StorageReadCache(total_bytes=66048, retained_bytes=0)
    try:
        with ExitStack() as owners:
            inventory = await read_reader_row_inventory(
                observed,
                select(table.c.label, table.c.payload)
                .where(table.c.owner == "alice")
                .order_by(table.c.id.desc())
                .limit(1),
                identity_column=table.c.id,
                order_by=(table.c.id.desc(),),
                read_cache=cache,
                owners=owners,
                json_columns=(1,),
            )
            assert inventory.rows[0][0] == 2 and len(inventory.rows) == 1
            assert inventory.planned_count == 1
            assert (
                inventory.planned_bytes
                == inventory.planned_max_row_bytes
                == inventory.rows[0][1]
            )
            assert inventory.planned_bytes > 66048
            assert cache.used_bytes == 66048
            assert all(result.closed for result in observed.results)
            assert all(
                type(value) in (int, bool)
                for row in observed.results[1].delivered
                for value in row
            )
            assert engine.pool.checkedout() == 0
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("growth", ["count", "sum", "max", "empty"])
async def test_capture_growth_gates_all_metadata(inventory_db, growth):
    _, sessions, table = inventory_db
    if growth == "sum":
        async with sessions() as db:
            await db.execute(update(table).where(table.c.id == 1).values(label="a"))
            await db.commit()
    cache = StorageReadCache(total_bytes=128 * 1024, retained_bytes=0)

    async def change():
        assert observed.results[0].closed
        async with sessions() as db:
            if growth in ("count", "empty"):
                await db.execute(
                    insert(table).values(
                        id=4,
                        owner="absent" if growth == "empty" else "alice",
                        payload=null(),
                    )
                )
            elif growth == "sum":
                await db.execute(
                    update(table).where(table.c.id == 1).values(label="abcd")
                )
            else:
                await db.execute(update(table).where(table.c.id == 1).values(label=""))
                await db.execute(
                    update(table).where(table.c.id == 2).values(label="abcdefgh")
                )
            await db.commit()

    observed = ObservedSql(sessions, change)
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as error:
                await read_reader_row_inventory(
                    observed,
                    select(table.c.label, table.c.payload)
                    .where(
                        table.c.owner == ("absent" if growth == "empty" else "alice")
                    )
                    .order_by(table.c.id),
                    identity_column=table.c.id,
                    order_by=(table.c.id,),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(1,),
                )
            assert type(error.value) is StorageError
            assert error.value.code == "storage.busy" and error.value.retryable
            assert all(
                tuple(row) == (False, None, None, None)
                for row in observed.results[1].delivered
            )
            assert all(result.closed for result in observed.results)
            assert cache.used_bytes > 0
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_inventory_refusal_precedes_capture(inventory_db):
    _, sessions, table = inventory_db
    observed = ObservedSql(sessions)
    cache = StorageReadCache(total_bytes=65536, retained_bytes=0)
    try:
        with ExitStack() as owners:
            with pytest.raises(ReaderSqlAdmissionError):
                await read_reader_row_inventory(
                    observed,
                    select(table.c.payload),
                    identity_column=table.c.id,
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
            assert len(observed.results) == 1 and observed.results[0].closed
            assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_sqlite_nul_utf8_and_captured_order(inventory_db):
    engine, sessions, table = inventory_db
    if engine.dialect.name != "sqlite":
        pytest.skip("PostgreSQL TEXT disallows U+0000")
    async with sessions() as db:
        await db.execute(update(table).where(table.c.id == 1).values(label="\0界🙂"))
        await db.commit()
    cache = StorageReadCache(total_bytes=128 * 1024, retained_bytes=0)
    try:
        with ExitStack() as owners:
            observed = ObservedSql(sessions)
            inventory = await read_reader_row_inventory(
                observed,
                select(table.c.label)
                .where(table.c.owner == "alice")
                .order_by(table.c.id.desc()),
                identity_column=table.c.id,
                order_by=(table.c.id.desc(),),
                read_cache=cache,
                owners=owners,
            )
            assert inventory.rows == ((2, 5), (1, 9))
            assert (
                inventory.planned_count,
                inventory.planned_bytes,
                inventory.planned_max_row_bytes,
            ) == (2, 14, 9)
            assert all(result.closed for result in observed.results)
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()
