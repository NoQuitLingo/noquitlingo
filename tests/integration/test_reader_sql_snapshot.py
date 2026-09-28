# ruff: noqa: F811 -- shared PostgreSQL/SQLite fixture owner
"""Byte admission must hold in the actual hydration statement, not a preflight."""

from contextlib import ExitStack
import json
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
    insert,
    select,
    update,
)

from app.services.content.core.content_bundle_overlay_service import (
    exclude_mastered_study_highlights,
    project_study_overlay,
)
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_rows,
)
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def snapshot_db(library_database):
    engine, sessions = library_database
    table = Table(
        "reader_snapshot_values",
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
                {"id": 1, "owner": "alice", "label": "界🙂", "payload": ["A", "Ｂ"]},
                {
                    "id": 2,
                    "owner": "alice",
                    "label": "newest",
                    "payload": {"nested": [1, None]},
                },
                {
                    "id": 3,
                    "owner": "bob",
                    "label": "foreign" * 10000,
                    "payload": ["secret"],
                },
            ],
        )
        await db.commit()
    return engine, sessions, table


@pytest.mark.asyncio
async def test_snapshot_preserves_domain_filter_order_limit_and_raw_json(snapshot_db):
    _, sessions, table = snapshot_db
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    statement = (
        select(table.c.id, table.c.label, table.c.payload)
        .where(table.c.owner == "alice")
        .order_by(table.c.id.desc())
        .limit(1)
    )
    with ExitStack() as owners:
        async with sessions() as db:
            rows = await read_reader_rows(
                db, statement, read_cache=cache, owners=owners, json_columns=(2,)
            )
        assert cache.used_bytes > 64 * 1024
        assert len(rows.rows) == 1
        assert rows.rows[0][:2] == (2, "newest")
        assert isinstance(rows.rows[0][2], str)
        assert json.loads(rows.rows[0][2]) == {"nested": [1, None]}
        assert rows.decode() == ((2, "newest", {"nested": [1, None]}),)
    assert cache.used_bytes == 0
    await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("growth", ["text", "json", "rows"])
async def test_growth_after_preflight_never_reaches_the_driver(snapshot_db, growth):
    _, sessions, table = snapshot_db
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    statement = select(table.c.label, table.c.payload).where(table.c.owner == "alice")
    hydrated = []

    class ChangingSnapshot:
        calls = 0

        async def execute(self, query):
            self.calls += 1
            async with sessions() as db:
                result = await db.execute(query)
            if self.calls == 1:
                async with sessions() as db:
                    if growth == "rows":
                        await db.execute(
                            insert(table),
                            [
                                {
                                    "id": index + 10,
                                    "owner": "alice",
                                    "label": None,
                                    "payload": None,
                                }
                                for index in range(1000)
                            ],
                        )
                    else:
                        await db.execute(
                            update(table)
                            .where(table.c.id == 1)
                            .values(
                                **(
                                    {"label": "giant" * 100000}
                                    if growth == "text"
                                    else {"payload": ["giant"] * 100000}
                                )
                            )
                        )
                    await db.commit()
            else:
                # Inspect exactly what SQL returned, before the helper sees it.
                frozen = result.freeze()
                hydrated.extend(frozen.data)
                result = frozen()
            return result

    session = ChangingSnapshot()
    with ExitStack() as owners:
        with pytest.raises(StorageError) as error:
            await read_reader_rows(
                session, statement, read_cache=cache, owners=owners, json_columns=(1,)
            )
        assert error.value.code == "storage.busy"
        assert not isinstance(error.value, ReaderSqlAdmissionError)
        assert error.value.retryable
        assert session.calls == 2
        assert len(hydrated) <= 3
        assert hydrated
        assert all(tuple(row) == (False, None, None) for row in hydrated)
        assert cache.used_bytes > 0
    assert cache.used_bytes == 0
    await cache.aclose()


@pytest.mark.asyncio
async def test_capacity_refusal_does_not_execute_the_data_query(snapshot_db):
    _, sessions, table = snapshot_db
    cache = StorageReadCache(total_bytes=64 * 1024, retained_bytes=0)
    calls = []

    class PlanningOnly:
        async def execute(self, query):
            calls.append(query)
            assert len(calls) == 1, "must reserve before hydration"
            async with sessions() as db:
                return await db.execute(query)

    with ExitStack() as owners:
        with pytest.raises(StorageError) as error:
            await read_reader_rows(
                PlanningOnly(),
                select(table.c.label).where(table.c.owner == "alice"),
                read_cache=cache,
                owners=owners,
            )
        assert isinstance(error.value, ReaderSqlAdmissionError)
        assert error.value.code == "storage.busy"
    assert cache.used_bytes == 0
    await cache.aclose()


@pytest.mark.asyncio
async def test_sqlite_nul_and_multibyte_text_are_charged_in_full(snapshot_db):
    engine, sessions, table = snapshot_db
    if engine.dialect.name != "sqlite":
        pytest.skip("PostgreSQL text disallows U+0000")
    label = "\0" + "界🙂" * 1000
    async with sessions() as db:
        await db.execute(update(table).where(table.c.id == 1).values(label=label))
        await db.commit()
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    with ExitStack() as owners:
        async with sessions() as db:
            rows = await read_reader_rows(
                db,
                select(table.c.label).where(table.c.id == 1),
                read_cache=cache,
                owners=owners,
            )
        assert rows.rows == ((label,),)
        assert cache.used_bytes >= len(label.encode("utf-8")) * 256
    assert cache.used_bytes == 0
    await cache.aclose()


@pytest.mark.asyncio
async def test_empty_snapshot_has_no_synthetic_row_or_unowned_allocation(snapshot_db):
    _, sessions, table = snapshot_db
    cache = StorageReadCache(total_bytes=64 * 1024, retained_bytes=0)
    with ExitStack() as owners:
        async with sessions() as db:
            rows = await read_reader_rows(
                db,
                select(table.c.payload).where(table.c.owner == "absent"),
                read_cache=cache,
                owners=owners,
                json_columns=(0,),
            )
        assert rows.rows == rows.decode() == ()
        assert cache.used_bytes == 64 * 1024
    assert cache.used_bytes == 0
    await cache.aclose()


@pytest.mark.asyncio
async def test_nfkc_expansion_and_astral_width_fit_the_live_snapshot_reservation(
    snapshot_db,
):
    _, sessions, table = snapshot_db
    # U+FDFA expands into 18 code points; the emoji widens all resulting strings.
    # Mastery exclusion deliberately repeats existing normalization semantics.
    word = "\ufdfa" * 20000 + "\U0001f642"
    async with sessions() as db:
        await db.execute(update(table).where(table.c.id == 1).values(label=word))
        await db.commit()
    cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)
    tracemalloc.start()
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                snapshot = await read_reader_rows(
                    db,
                    select(table.c.label, table.c.owner).where(table.c.id == 1),
                    read_cache=cache,
                    owners=owners,
                )
            overlay = project_study_overlay([], snapshot.decode(), [])
            exclude_mastered_study_highlights(overlay, set())
            encoded = json.dumps(overlay, ensure_ascii=False).encode("utf-8")
            assert overlay["lookup_count"] == 1 and len(encoded) > len(word.encode())
            _, peak = tracemalloc.get_traced_memory()
            assert peak < cache.used_bytes
    finally:
        tracemalloc.stop()
        await cache.aclose()
    assert cache.used_bytes == 0
