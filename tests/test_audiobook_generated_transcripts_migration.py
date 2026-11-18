"""Generation evidence conversion must not infer audio equality or user choices."""

from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa

from app.db import local_schema
from app.db.audiobook_transcript_staging_v1 import (
    upgrade_audiobook_transcript_staging_v1,
)
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.test_audiobook_transcript_migration import (
    EMPTY_DOCUMENT_ID,
    EMPTY_DOCUMENT_JSON,
    assert_integrity,
    engine_for,
)
from tests.test_audiobook_transcript_staging_migration import seed_normalized, snapshots

TABLE = "audiobook_generated_transcripts"
REVISION = (20, "audiobook-generated-transcripts-v1")
EVIDENCE = dict(
    audio_sha256="a" * 64,
    audio_size=2**31 + 1,
    coverage_kind="whole_recording",
    language="und",
    generation_profile="b" * 64,
    document_id=EMPTY_DOCUMENT_ID,
)


def migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/2ce5f8a0d3b4_audiobook_generated_transcripts.py"
    )
    spec = spec_from_file_location(path.stem, path)
    value = module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


def seed_prior(connection):
    tables = seed_normalized(connection)
    upgrade_audiobook_transcript_staging_v1(connection)
    parts = sa.Table(
        "audiobook_transcript_staging_parts", sa.MetaData(), autoload_with=connection
    )
    connection.execute(
        parts.insert().values(
            operation_key="unfinished-private-operation",
            document_id=EMPTY_DOCUMENT_ID,
            part_index=0,
            content_text=EMPTY_DOCUMENT_JSON,
        )
    )
    return (*tables, parts)


def exercise_conversion(connection):
    tables = seed_prior(connection)
    before = snapshots(connection, tables)
    revision = migration()
    assert revision.down_revision == "1bd4e7f9c2a3"
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
        revision.upgrade()
    evidence = sa.Table(TABLE, sa.MetaData(), autoload_with=connection)
    assert connection.scalar(sa.select(sa.func.count()).select_from(evidence)) == 0
    assert snapshots(connection, tables) == before
    assert {c.name for c in evidence.columns} == {*EVIDENCE, "created_at"}
    connection.execute(evidence.insert().values(**EVIDENCE))
    with Operations.context(MigrationContext.configure(connection)):
        with pytest.raises(RuntimeError, match="Retain generated transcript evidence"):
            revision.downgrade()
    assert connection.scalar(sa.select(sa.func.count()).select_from(evidence)) == 1
    assert snapshots(connection, tables) == before
    connection.execute(evidence.delete())
    with Operations.context(MigrationContext.configure(connection)):
        revision.downgrade()
    assert TABLE not in sa.inspect(connection).get_table_names()
    assert snapshots(connection, tables) == before
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
    assert snapshots(connection, tables) == before


@pytest.mark.asyncio
async def test_evidence_schema_preserves_retained_text_choices_and_pending_work(
    tmp_path,
):
    engine = engine_for(tmp_path / "evidence.db")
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
async def test_desktop_20_failure_reopen_replay_retains_all_prior_authority(
    tmp_path, failure, monkeypatch
):
    monkeypatch.setattr(
        local_schema,
        "LOCAL_SCHEMA_REVISIONS",
        tuple(row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 20),
    )
    engine = engine_for(tmp_path / "desktop.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            tables = await connection.run_sync(seed_prior)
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
                    if n < 20
                ],
            )
        if failure:

            def inject(_connection, _cursor, statement, parameters, *_):
                if (
                    "CREATE TABLE " + TABLE in statement
                    if failure == "table"
                    else "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 20
                ):
                    raise RuntimeError("injected evidence migration failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected evidence migration"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            await engine.dispose()
            async with engine.connect() as connection:
                assert (
                    await connection.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 19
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
