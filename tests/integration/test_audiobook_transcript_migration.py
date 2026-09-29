# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture owner
"""Real SQL conversion and transcript-selection scope constraints."""

import pytest
from sqlalchemy import MetaData, select
from sqlalchemy.exc import IntegrityError

from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.test_audiobook_transcript_migration import exercise_conversion

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_transcript_conversion_and_scoped_selection_foreign_keys(
    library_database,
):
    engine, _ = library_database
    context = (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )
    async with context as connection:
        await connection.run_sync(exercise_conversion)
    async with engine.begin() as connection:
        metadata = MetaData()
        await connection.run_sync(metadata.reflect)
        selections = metadata.tables["audiobook_transcript_selections"]
        publications = metadata.tables["audiobook_prepared_transcripts"]
        scope = dict(
            user_id="alice",
            publication_id="retained-en",
            book_id="rss-book",
            track_id="track",
            source_revision="a" * 64,
            language="en",
        )
        for column in (
            "publication_id",
            "book_id",
            "track_id",
            "source_revision",
            "language",
        ):
            nested = await connection.begin_nested()
            try:
                with pytest.raises(IntegrityError):
                    await connection.execute(
                        selections.insert().values(**{**scope, column: "wrong"})
                    )
            finally:
                await nested.rollback()
        await connection.execute(selections.insert().values(**scope))
        # A selected immutable publication cannot disappear beneath learning UI.
        nested = await connection.begin_nested()
        try:
            with pytest.raises(IntegrityError):
                await connection.execute(
                    publications.delete().where(publications.c.id == "retained-en")
                )
        finally:
            await nested.rollback()
        assert (
            await connection.scalar(select(selections.c.publication_id))
            == "retained-en"
        )
