"""Operation scratch must not rewrite retained documents/publications/choices."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa

from app.db import local_schema
from app.db.audiobook_transcripts_v1 import upgrade_audiobook_transcripts_v1
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.test_audiobook_transcript_migration import (
    EMPTY_DOCUMENT_ID,
    EMPTY_DOCUMENT_JSON,
    T0,
    assert_integrity,
    engine_for,
    seed_prior,
)

TABLE = "audiobook_transcript_staging_parts"
REVISION = (19, "audiobook-transcript-staging-v1")


def migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/1bd4e7f9c2a3_audiobook_transcript_staging.py"
    )
    spec = spec_from_file_location(path.stem, path)
    value = module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


def seed_normalized(connection):
    seed_prior(connection)
    upgrade_audiobook_transcripts_v1(connection)
    metadata = sa.MetaData()
    metadata.reflect(connection)
    document = metadata.tables["audiobook_transcript_documents"]
    publication = metadata.tables["audiobook_prepared_transcripts"]
    selection = metadata.tables["audiobook_transcript_selections"]
    connection.execute(
        document.insert().values(
            id=EMPTY_DOCUMENT_ID,
            format_version=1,
            content_json=EMPTY_DOCUMENT_JSON,
            segment_count=0,
            size_bytes=len(EMPTY_DOCUMENT_JSON),
            created_at=T0,
        )
    )
    scope = dict(
        book_id="managed-retained",
        track_id="chapter",
        source_revision="a" * 64,
        language="und",
    )
    connection.execute(
        publication.insert().values(
            id="normalized",
            **scope,
            transcript_revision=EMPTY_DOCUMENT_ID,
            document_id=EMPTY_DOCUMENT_ID,
            segment_count=0,
            storage_key=None,
            created_at=T0,
            updated_at=T0,
        )
    )
    connection.execute(
        selection.insert(),
        [
            dict(
                user_id=user,
                **scope,
                publication_id="normalized",
                created_at=T0,
                updated_at=T0,
            )
            for user in ("alice", "bob")
        ],
    )
    return (document, publication, selection)


def snapshots(connection, tables):
    return [
        connection.execute(sa.select(table).order_by(*table.primary_key.columns)).all()
        for table in tables
    ]


def exercise_conversion(connection):
    tables = seed_normalized(connection)
    before = snapshots(connection, tables)
    revision = migration()
    assert revision.down_revision == "0ac3d6e8b192"
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
        revision.upgrade()
    assert snapshots(connection, tables) == before
    parts = sa.Table(TABLE, sa.MetaData(), autoload_with=connection)
    assert {column.name for column in parts.columns} == {
        "operation_key",
        "document_id",
        "part_index",
        "content_text",
        "created_at",
    }
    connection.execute(
        parts.insert().values(
            operation_key="interrupted-import",
            document_id=EMPTY_DOCUMENT_ID,
            part_index=0,
            content_text=EMPTY_DOCUMENT_JSON,
        )
    )
    with Operations.context(MigrationContext.configure(connection)):
        with pytest.raises(RuntimeError, match="Reconcile pending transcript"):
            revision.downgrade()
    assert connection.scalar(sa.select(sa.func.count()).select_from(parts)) == 1
    assert snapshots(connection, tables) == before
    connection.execute(parts.delete())
    with Operations.context(MigrationContext.configure(connection)):
        revision.downgrade()
    assert TABLE not in sa.inspect(connection).get_table_names()
    assert snapshots(connection, tables) == before
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
    assert snapshots(connection, tables) == before


@pytest.mark.asyncio
async def test_nonempty_staging_schema_conversion_and_guarded_roundtrip(tmp_path):
    engine = engine_for(tmp_path / "staging.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(exercise_conversion)
        await engine.dispose()
        async with engine.connect() as connection:
            await assert_integrity(connection)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "table", "ledger"])
async def test_desktop_19_rolls_back_reopens_replays_without_changing_retained_text(
    tmp_path, failure, monkeypatch
):
    # Freeze this historical conversion at its own ledger entry. Later revisions
    # exercise the complete newer prefix without changing revision 19's contract.
    monkeypatch.setattr(
        local_schema,
        "LOCAL_SCHEMA_REVISIONS",
        tuple(row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 19),
    )
    engine = engine_for(tmp_path / "desktop.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            tables = await connection.run_sync(seed_normalized)
            before = await connection.run_sync(lambda c: snapshots(c, tables))
            await connection.execute(
                sa.text(
                    "CREATE TABLE local_schema_migrations (revision INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)"
                )
            )
            await connection.execute(
                sa.text(
                    "INSERT INTO local_schema_migrations VALUES (:revision, :name, '2026-09-01')"
                ),
                [
                    dict(revision=n, name=name)
                    for n, name in local_schema.LOCAL_SCHEMA_REVISIONS
                    if n < 19
                ],
            )
        if failure:

            def inject(_connection, _cursor, statement, parameters, *_):
                if (
                    "CREATE TABLE " + TABLE in statement
                    if failure == "table"
                    else "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 19
                ):
                    raise RuntimeError("injected staging migration failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected staging migration"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            await engine.dispose()
            async with engine.connect() as connection:
                assert (
                    await connection.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 18
                )
                assert TABLE not in await connection.run_sync(
                    lambda c: sa.inspect(c).get_table_names()
                )
                assert (
                    await connection.run_sync(lambda c: snapshots(c, tables)) == before
                )
                await assert_integrity(connection)
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            assert await connection.run_sync(lambda c: snapshots(c, tables)) == before
            assert (
                await connection.execute(
                    sa.text(
                        "SELECT revision, name FROM local_schema_migrations ORDER BY revision DESC LIMIT 1"
                    )
                )
            ).one() == REVISION
            assert (
                await connection.scalar(sa.text("SELECT count(*) FROM " + TABLE)) == 0
            )
            await assert_integrity(connection)
    finally:
        await engine.dispose()
