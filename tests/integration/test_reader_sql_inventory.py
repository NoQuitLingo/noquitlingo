# ruff: noqa: F811 -- shared PostgreSQL/SQLite fixture owner
"""Metadata-only frozen SQL membership for paged history replay."""

import asyncio
from contextlib import ExitStack
import tracemalloc

import pytest
import pytest_asyncio
from sqlalchemy import (
    Column,
    Integer,
    JSON,
    MetaData,
    Table,
    Text,
    cast,
    insert,
    literal,
    null,
    select,
    update,
)
from sqlalchemy.sql import visitors
from sqlalchemy.sql.selectable import CTE

from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_row_inventory,
)
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_reader_sql_transport import ObservedSql as BufferedSql

pytestmark = pytest.mark.integration


class ObservedStream:
    def __init__(self, result, db, owner):
        self.result, self.db, self.owner = result, db, owner
        self.closed = False
        self.delivered = []
        self.page_sizes = []

    async def partitions(self, maximum):
        async for rows in self.result.partitions(maximum):
            assert len(rows) <= maximum <= 128
            self.page_sizes.append(len(rows))
            if self.owner.retain_rows:
                self.delivered.extend(rows)
            yield rows

    async def close(self):
        if self.owner.close_gate is not None:
            entered, release = self.owner.close_gate
            entered.set()
            await release.wait()
        try:
            await self.result.close()
        finally:
            await self.db.close()
            self.closed = True


class ObservedSql(BufferedSql):
    def __init__(self, sessions, before_hydration=None, *, retain_rows=True):
        super().__init__(sessions, before_hydration)
        self.retain_rows = retain_rows
        self.close_gate = None

    async def stream(self, query, *, execution_options):
        assert 1 <= execution_options["yield_per"] <= 128
        relations = {
            tuple(part.c.keys())
            for part in visitors.iterate(query)
            if isinstance(part, CTE)
        }
        # Shared SQL relations carry only numeric controls/statistics, not the
        # selected JSON bodies; bounded driver pages must not hide a new spool.
        assert relations == {
            ("identity", "ordinal", "raw_bytes"),
            ("row_count", "byte_count", "max_row_bytes", "identity_count"),
        }
        if self.before_hydration is not None:
            await self.before_hydration()
        db = self.sessions()
        try:
            result = await db.stream(query, execution_options=execution_options)
        except BaseException:
            await db.close()
            raise
        observed = ObservedStream(result, db, self)
        self.results.append(observed)
        return observed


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
    charge = 64 * 1024 + 2 * 1024 + 64
    cache = StorageReadCache(total_bytes=charge, retained_bytes=0)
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
            assert cache.used_bytes == charge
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
                tuple(row) == (False, None, None, None, True)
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
            assert tuple(inventory.rows) == ((2, 5), (1, 9))
            assert inventory.captured_bytes == 14
            assert inventory.captured_max_row_bytes == 9
            assert (
                inventory.planned_count,
                inventory.planned_bytes,
                inventory.planned_max_row_bytes,
            ) == (2, 14, 9)
            assert all(result.closed for result in observed.results)
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_large_inventory_uses_compact_controls_and_bounded_driver_pages(
    inventory_db,
):
    engine, sessions, table = inventory_db
    count = 150_000
    numbers = select(literal(4).label("number")).cte(recursive=True)
    numbers = numbers.union_all(
        select(numbers.c.number + 1).where(numbers.c.number < count + 3)
    )
    async with sessions() as db:
        await db.execute(
            insert(table).from_select(
                ("id", "owner", "label", "payload"),
                select(numbers.c.number, literal("alice"), literal("x"), null()),
            )
        )
        await db.commit()
    cache = StorageReadCache(total_bytes=64 * 1024**2, retained_bytes=0)
    observed = ObservedSql(sessions, retain_rows=False)
    try:
        with ExitStack() as owners:
            tracemalloc.start()
            before, _ = tracemalloc.get_traced_memory()
            try:
                inventory = await read_reader_row_inventory(
                    observed,
                    select(table.c.label).where(table.c.id >= 4).order_by(table.c.id),
                    identity_column=table.c.id,
                    order_by=(table.c.id,),
                    read_cache=cache,
                    owners=owners,
                )
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
            # Former whole-driver inventory needed >64MiB before capture. The
            # unchanged budget now retains all150k rows, not a capped subset.
            assert 64 * 1024 + count * 512 > 64 * 1024**2
            assert len(inventory.rows) == inventory.planned_count == count
            assert cache.used_bytes < 16 * 1024**2
            assert peak - before <= cache.used_bytes
            assert inventory.rows[0] == (4, 2)
            assert inventory.rows[-1] == (count + 3, 7)
            assert len(inventory.rows[::-1]) == count
            assert inventory.rows[::-1][0] == inventory.rows[-1]
            assert tuple(inventory.rows[:2]) == ((4, 2), (5, 2))
            assert inventory.captured_bytes == inventory.planned_bytes
            assert inventory.captured_max_row_bytes == 7
            assert max(observed.results[1].page_sizes) == 128
            assert sum(observed.results[1].page_sizes) == count
            assert all(result.closed for result in observed.results)
            assert engine.pool.checkedout() == 0
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("change_after_preflight", [False, True])
async def test_duplicate_identities_are_rejected_inside_sql_snapshot(
    inventory_db, change_after_preflight
):
    engine, sessions, table = inventory_db
    async with sessions() as db:
        await db.execute(update(table).where(table.c.id == 1).values(label="1"))
        await db.execute(
            update(table)
            .where(table.c.id == 2)
            .values(label="2" if change_after_preflight else "1")
        )
        await db.commit()

    async def duplicate():
        async with sessions() as db:
            await db.execute(update(table).where(table.c.id == 2).values(label="1"))
            await db.commit()

    observed = ObservedSql(sessions, duplicate if change_after_preflight else None)
    cache = StorageReadCache(total_bytes=128 * 1024, retained_bytes=0)
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as error:
                await read_reader_row_inventory(
                    observed,
                    select(table.c.label).where(table.c.owner == "alice"),
                    identity_column=cast(table.c.label, Integer),
                    order_by=(table.c.id,),
                    read_cache=cache,
                    owners=owners,
                )
            assert error.value.code == "storage.invalid_request"
            if change_after_preflight:
                assert all(
                    tuple(row) == (False, None, None, None, False)
                    for row in observed.results[1].delivered
                )
            else:
                assert len(observed.results) == 1
            assert all(result.closed for result in observed.results)
            assert engine.pool.checkedout() == 0
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_repeated_cancellation_drains_cursor_before_inventory_loan(
    inventory_db,
):
    engine, sessions, table = inventory_db
    entered, release = asyncio.Event(), asyncio.Event()
    observed = ObservedSql(sessions)
    observed.close_gate = entered, release
    cache = StorageReadCache(total_bytes=128 * 1024, retained_bytes=0)

    async def capture():
        with ExitStack() as owners:
            return await read_reader_row_inventory(
                observed,
                select(table.c.label).where(table.c.owner == "alice"),
                identity_column=table.c.id,
                order_by=(table.c.id,),
                read_cache=cache,
                owners=owners,
            )

    task = asyncio.create_task(capture())
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert cache.used_bytes > 0 and engine.pool.checkedout() == 1
        for _ in range(2):
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done() and cache.used_bytes > 0
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert cache.used_bytes == 0 and engine.pool.checkedout() == 0
        assert all(result.closed for result in observed.results)
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        await cache.aclose()
