# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture owner
"""Nonempty Podcast asset DDL on SQLite and opt-in actual PostgreSQL."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa

from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_podcast_review_asset_migration import (
    ASSETS,
    OBJECT_ID,
    assert_asset_schema,
    columns,
    exercise_constraints,
    exercise_conversion,
    indexes,
    migration,
    seed_prior,
    snapshot,
    upgrade,
)

pytestmark = pytest.mark.integration


def schema_owner(engine):
    return (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )


@pytest.mark.asyncio
async def test_asset_conversion_retains_review_and_enforces_links(library_database):
    engine, _ = library_database
    async with schema_owner(engine) as connection:
        tables, before = await connection.run_sync(exercise_conversion)
    await engine.dispose()
    async with engine.begin() as connection:
        assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
        await connection.run_sync(assert_asset_schema)
        await connection.run_sync(exercise_constraints)


@pytest.mark.asyncio
async def test_asset_failed_ddl_rolls_back_before_reopen_and_retry(library_database):
    engine, _ = library_database
    async with engine.begin() as connection:
        tables = await connection.run_sync(seed_prior)
        before = await connection.run_sync(lambda c: snapshot(c, tables))
        before_indexes = await connection.run_sync(lambda c: indexes(c, tables))
        before_columns = await connection.run_sync(columns)

    def inject(_connection, _cursor, statement, *_):
        if (
            f"ALTER TABLE _alembic_tmp_{ASSETS} RENAME TO {ASSETS}" in statement
            or "ADD CONSTRAINT ck_podcast_review_clip_asset_storage" in statement
        ):
            raise RuntimeError("injected Podcast asset DDL failure")

    sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
    try:
        with pytest.raises(RuntimeError, match="injected Podcast asset DDL"):
            async with schema_owner(engine) as connection:
                await connection.run_sync(upgrade)
    finally:
        sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
    await engine.dispose()
    async with engine.connect() as connection:
        assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
        assert await connection.run_sync(columns) == before_columns
        assert await connection.run_sync(lambda c: indexes(c, tables)) == before_indexes
        assert f"_alembic_tmp_{ASSETS}" not in await connection.run_sync(
            lambda c: sa.inspect(c).get_table_names()
        )
    async with schema_owner(engine) as connection:
        await connection.run_sync(upgrade)
    async with engine.begin() as connection:
        assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
        await connection.run_sync(assert_asset_schema)
        await connection.run_sync(exercise_constraints)


@pytest.mark.asyncio
async def test_downgrade_refuses_committed_independent_asset_link(library_database):
    engine, _ = library_database
    async with schema_owner(engine) as connection:
        tables = await connection.run_sync(seed_prior)
        await connection.run_sync(upgrade)
    async with engine.begin() as connection:
        # Asset 30 deliberately has no Clip. Its domain link is still retained
        # authority and cannot be discarded by a structural downgrade.
        await connection.execute(
            sa.text(
                f"UPDATE {ASSETS} SET relative_path=NULL, managed_object_id=:id WHERE id=30"
            ),
            {"id": OBJECT_ID},
        )
        before = await connection.run_sync(lambda c: snapshot(c, tables))
        before_indexes = await connection.run_sync(lambda c: indexes(c, tables))
    await engine.dispose()

    def downgrade(connection):
        with Operations.context(MigrationContext.configure(connection)):
            migration().downgrade()

    with pytest.raises(RuntimeError, match="coordinated backup recovery"):
        async with schema_owner(engine) as connection:
            await connection.run_sync(downgrade)
    await engine.dispose()
    async with engine.begin() as connection:
        assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
        assert await connection.run_sync(lambda c: indexes(c, tables)) == before_indexes
        assert (
            await connection.scalar(
                sa.text(f"SELECT managed_object_id FROM {ASSETS} WHERE id=30")
            )
            == OBJECT_ID
        )
        await connection.run_sync(assert_asset_schema)
        if engine.dialect.name == "sqlite":
            assert await connection.scalar(sa.text("PRAGMA foreign_keys")) == 1
            assert (
                await connection.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
