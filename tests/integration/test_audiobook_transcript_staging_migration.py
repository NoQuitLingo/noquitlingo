# ruff: noqa: F811 -- shared isolated SQL fixture owner
"""Real PostgreSQL/SQLite scratch migration and chunk constraints."""

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_audiobook_transcript_staging_migration import TABLE, exercise_conversion

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_staging_conversion_preserves_authority_and_enforces_bounded_parts(
    library_database,
):
    engine, _ = library_database
    owner = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with owner as connection:
        await connection.run_sync(exercise_conversion)
    async with engine.begin() as connection:
        metadata = sa.MetaData()
        await connection.run_sync(metadata.reflect)
        table = metadata.tables[TABLE]
        valid = dict(
            operation_key="operation",
            document_id="a" * 64,
            part_index=0,
            content_text="utf8 世界 🙂",
        )
        for changed in (
            {"operation_key": ""},
            {"operation_key": "a" * 121},
            {"document_id": "b"},
            {"part_index": -1},
            {"content_text": ""},
            {"content_text": "a" * 65537},
        ):
            nested = await connection.begin_nested()
            try:
                with pytest.raises(DBAPIError) as caught:
                    await connection.execute(
                        table.insert().values(**{**valid, **changed})
                    )
                if engine.dialect.name == "postgresql":
                    assert caught.value.orig.sqlstate == (
                        "22001"
                        if len(changed.get("operation_key", "")) > 120
                        else "23514"
                    )
                else:
                    assert isinstance(caught.value, IntegrityError)
            finally:
                await nested.rollback()
        await connection.execute(table.insert().values(**valid))
        assert (
            await connection.scalar(sa.select(table.c.content_text))
            == valid["content_text"]
        )
