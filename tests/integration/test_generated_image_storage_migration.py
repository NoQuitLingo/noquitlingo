# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture owner
"""Real-dialect schema mechanics, not a live byte-conversion rehearsal."""

import pytest
import sqlalchemy as sa

from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_generated_image_storage_migration import (
    TABLE,
    assert_schema,
    downgrade,
    exercise_constraints,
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
async def test_image_schema_retains_bytes_and_enforces_typed_links(library_database):
    engine, _ = library_database
    async with schema_owner(engine) as connection:
        await connection.run_sync(seed_prior)
        before = await connection.run_sync(snapshot)
        await connection.run_sync(upgrade)
        await connection.run_sync(assert_schema)
        assert await connection.run_sync(snapshot) == before
        await connection.run_sync(downgrade)
        assert await connection.run_sync(snapshot) == before
        await connection.run_sync(upgrade)
    await engine.dispose()
    async with engine.begin() as connection:
        await connection.run_sync(exercise_constraints)
    with pytest.raises(RuntimeError, match="coordinated backup recovery"):
        async with schema_owner(engine) as connection:
            await connection.run_sync(downgrade)
    await engine.dispose()
    async with engine.connect() as connection:
        await connection.run_sync(assert_schema)
        assert (
            await connection.scalar(
                sa.text(
                    "SELECT count(*) FROM generated_images WHERE managed_object_id IS NOT NULL"
                )
            )
            == 2
        )


@pytest.mark.asyncio
async def test_image_schema_failed_replacement_rolls_back(library_database):
    engine, _ = library_database
    async with engine.begin() as connection:
        await connection.run_sync(seed_prior)
        before = await connection.run_sync(snapshot)

    def inject(_connection, _cursor, statement, *_):
        if (
            "ALTER TABLE _alembic_tmp_generated_images RENAME" in statement
            or "ADD CONSTRAINT ck_generated_images_storage" in statement
        ):
            raise RuntimeError("injected image DDL failure")

    sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
    try:
        with pytest.raises(RuntimeError, match="injected image DDL failure"):
            async with schema_owner(engine) as connection:
                await connection.run_sync(upgrade)
    finally:
        sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
    await engine.dispose()
    async with engine.connect() as connection:
        assert await connection.run_sync(snapshot) == before
        assert "managed_object_id" not in await connection.run_sync(
            lambda c: {row["name"] for row in sa.inspect(c).get_columns(TABLE)}
        )
        assert "_alembic_tmp_generated_images" not in await connection.run_sync(
            lambda c: sa.inspect(c).get_table_names()
        )
    async with schema_owner(engine) as connection:
        await connection.run_sync(upgrade)
        await connection.run_sync(assert_schema)
        assert await connection.run_sync(snapshot) == before
