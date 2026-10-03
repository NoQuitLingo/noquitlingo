# ruff: noqa: F811 -- shared real SQLite/PostgreSQL fixture
"""Consumed study controls retain semantics without unused event hydration."""

from contextlib import ExitStack

import pytest
import pytest_asyncio
from sqlalchemy import Column, Integer, MetaData, Table, insert, select, update

from app.db.types import AppJSON
from app.services.content.core.content_bundle_overlay_service import (
    project_unclear_record,
)
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_transport_rows,
)
from app.services.content.reading.epub_study_controls import StudyInteractionControls
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_reader_sql_transport import ObservedSql

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def interaction_sql(library_database):
    engine, sessions = library_database
    table = Table(
        "study_interaction_controls",
        MetaData(),
        Column("id", Integer, primary_key=True),
        Column("payload", AppJSON),
    )
    async with engine.begin() as connection:
        await connection.run_sync(table.create)
    return engine, sessions, table


def stage(value):
    return {"action": "simplify_stage", "stage": value}


def outcome(events):
    try:
        result = project_unclear_record((4, "unclear", "meaning", events))
        return result, type(result["max_simplify_stage"])
    except (AttributeError, TypeError) as error:
        return type(error)


@pytest.mark.asyncio
async def test_control_projection_preserves_order_types_and_malformed_failures(
    interaction_sql,
):
    engine, sessions, table = interaction_sql
    cases = [
        None,
        [],
        {},
        "",
        False,
        0,
        True,
        "bad",
        {"bad": 1},
        [None],
        [False],
        ["bad"],
        [[]],
        [3],
        [stage(None)],
        [stage("3")],
        [stage([])],
        [stage({})],
        [stage(True), stage(1)],
        [stage(1), stage(True)],
        [stage(1.5), stage(1), stage(-1)],
        [stage(2**100 + 1), stage(2**100)],
        [{"action": "simplify_stage"}, stage(False), stage(-2)],
        [
            {"action": "read", "stage": "irrelevant"},
            {"action": ["simplify_stage"]},
            {"action": None},
            {},
            {**stage(2), "private": "ignored"},
            stage(True),
            stage(3),
        ],
    ]
    if engine.dialect.name == "sqlite":
        # SQLite accepts these serializer spellings; PostgreSQL JSONB rejects
        # them at insertion. Projection must not turn the former NaN into null.
        cases[:0] = [[stage(float("nan"))], [stage(float("inf"))]]
    async with sessions() as db:
        await db.execute(
            insert(table),
            [{"id": i, "payload": value} for i, value in enumerate(cases)],
        )
        await db.commit()
        projected = (
            await db.scalars(
                select(StudyInteractionControls(table.c.payload)).order_by(table.c.id)
            )
        ).all()
    assert len(projected) == len(cases)
    for original, actual in zip(cases, projected, strict=True):
        assert outcome(actual) == outcome(original), original
    assert projected[-1] == [stage(2), stage(True), stage(3)]
    assert projected[-2][0] == {"action": "simplify_stage"}


@pytest.mark.asyncio
async def test_unused_payload_and_events_never_enter_guarded_driver_data(
    interaction_sql,
):
    engine, sessions, table = interaction_sql
    original = [
        {"action": "read", "payload": "unused🙂" * 100000},
        *[{"action": "click", "stage": "ignored"} for _ in range(10000)],
        {**stage(2), "provider_response": "ignored🙂" * 100000},
    ]
    async with sessions() as db:
        await db.execute(insert(table).values(id=1, payload=original))
        await db.commit()
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    try:
        with ExitStack() as owners, pytest.raises(ReaderSqlAdmissionError):
            async with sessions() as db:
                await read_reader_transport_rows(
                    db,
                    select(table.c.payload),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
        assert cache.used_bytes == 0
        sql = ObservedSql(sessions)
        with ExitStack() as owners:
            rows = await read_reader_transport_rows(
                sql,
                select(StudyInteractionControls(table.c.payload)),
                read_cache=cache,
                owners=owners,
                json_columns=(0,),
            )
            assert engine.pool.checkedout() == 0
            assert rows.planned_bytes < 128
            actual = next(rows.iter_decoded())[0]
            assert actual == [stage(2)]
            assert outcome(actual) == outcome(original)
            assert all(result.closed for result in sql.results)
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("consumed_growth", [False, True])
async def test_data_statement_rechecks_projected_control_growth(
    interaction_sql,
    consumed_growth,
):
    _, sessions, table = interaction_sql
    async with sessions() as db:
        await db.execute(insert(table).values(id=1, payload=[stage(2)]))
        await db.commit()

    async def grow():
        value = (
            [stage("x" * 100000)]
            if consumed_growth
            else [{**stage(2), "unused": "x" * 100000}]
        )
        async with sessions() as db:
            await db.execute(update(table).where(table.c.id == 1).values(payload=value))
            await db.commit()

    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    sql = ObservedSql(sessions, grow)
    try:
        with ExitStack() as owners:
            if consumed_growth:
                with pytest.raises(StorageError, match="storage.busy"):
                    await read_reader_transport_rows(
                        sql,
                        select(StudyInteractionControls(table.c.payload)),
                        read_cache=cache,
                        owners=owners,
                        json_columns=(0,),
                    )
                assert all(row[1] is None for row in sql.results[-1].delivered)
            else:
                rows = await read_reader_transport_rows(
                    sql,
                    select(StudyInteractionControls(table.c.payload)),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
                assert next(rows.iter_decoded())[0] == [stage(2)]
        assert cache.used_bytes == 0
        assert all(result.closed for result in sql.results)
    finally:
        await cache.aclose()
