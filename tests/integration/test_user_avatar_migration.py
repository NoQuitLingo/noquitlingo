# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture owner
"""Opt-in real PostgreSQL avatar DDL, preservation, rollback and constraints."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa

from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_user_avatar_migration import (
    assert_avatar_schema,
    exercise_constraints,
    exercise_conversion,
    migration,
    seed_prior,
    snapshot,
)

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_avatar_conversion_retains_accounts_and_enforces_links(library_database):
    engine, _ = library_database
    owner = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with owner as connection:
        await connection.run_sync(exercise_conversion)
    await engine.dispose()
    async with engine.begin() as connection:
        await connection.run_sync(assert_avatar_schema)
        await connection.run_sync(exercise_constraints)


@pytest.mark.asyncio
async def test_avatar_failed_ddl_rolls_back_before_reopen_and_retry(library_database):
    engine, _ = library_database
    async with engine.begin() as connection:
        tables = await connection.run_sync(seed_prior)
        before = await connection.run_sync(lambda c: snapshot(c, tables))
        before_indexes = await connection.run_sync(
            lambda c: sa.inspect(c).get_indexes("users")
        )

    def inject(_connection, _cursor, statement, *_):
        if (
            "ALTER TABLE _alembic_tmp_users RENAME TO users" in statement
            or "ADD CONSTRAINT ck_users_avatar_object_requires_key" in statement
        ):
            raise RuntimeError("injected avatar DDL failure")

    def upgrade(connection):
        with Operations.context(MigrationContext.configure(connection)):
            migration().upgrade()

    sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
    try:
        owner = (
            sqlite_schema_transaction(engine)
            if engine.dialect.name == "sqlite"
            else engine.begin()
        )
        with pytest.raises(RuntimeError, match="injected avatar DDL"):
            async with owner as connection:
                await connection.run_sync(upgrade)
    finally:
        sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
    await engine.dispose()
    async with engine.connect() as connection:
        assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
        assert "avatar_object_id" not in await connection.run_sync(
            lambda c: {column["name"] for column in sa.inspect(c).get_columns("users")}
        )
        assert (
            await connection.run_sync(lambda c: sa.inspect(c).get_indexes("users"))
            == before_indexes
        )
    owner = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with owner as connection:
        await connection.run_sync(upgrade)
    async with engine.begin() as connection:
        assert await connection.run_sync(lambda c: snapshot(c, tables)) == before
        await connection.run_sync(exercise_constraints)
