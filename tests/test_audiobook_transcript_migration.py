"""Nonempty normalized-transcript schema conversion without inferred user choices."""

from datetime import UTC, datetime
import hashlib
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import local_schema
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.db.sqlite_schema_transaction import sqlite_schema_transaction

T0 = datetime(2026, 9, 1, tzinfo=UTC)
REVISION = (18, "normalized-audiobook-transcripts-v1")
EMPTY_DOCUMENT_JSON = '{"format_version":1,"segments":[]}'
EMPTY_DOCUMENT_ID = hashlib.sha256(EMPTY_DOCUMENT_JSON.encode("utf-8")).hexdigest()


def migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/0ac3d6e8b192_normalized_audiobook_transcripts.py"
    )
    spec = spec_from_file_location(path.stem, path)
    value = module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


def seed_prior(connection):
    # Frozen d1a4b7c9e203 definition, not the newly changed ORM table.
    metadata = sa.MetaData()
    table = sa.Table(
        "audiobook_prepared_transcripts",
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column("book_id", sa.String(80), nullable=False),
        sa.Column("track_id", sa.String(80), nullable=False),
        sa.Column("source_revision", sa.String(64), nullable=False),
        sa.Column("transcript_revision", sa.String(64), nullable=False),
        sa.Column("language", sa.String(35), nullable=False, server_default="und"),
        sa.Column("storage_key", sa.Text, nullable=False),
        sa.Column("segment_count", sa.Integer, nullable=False, server_default="0"),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Index(
            "idx_audiobook_prepared_transcripts_track",
            "book_id",
            "track_id",
            "created_at",
        ),
        sa.Index(
            "uq_audiobook_prepared_transcripts_revision",
            "book_id",
            "track_id",
            "source_revision",
            "language",
            "transcript_revision",
            unique=True,
        ),
    )
    table.create(connection)
    connection.execute(
        table.insert(),
        [
            dict(
                id="retained-en",
                book_id="rss-book",
                track_id="track",
                source_revision="a" * 64,
                transcript_revision="b" * 64,
                language="en",
                storage_key="private/old.srt",
                segment_count=17,
                created_at=T0,
                updated_at=T0,
            ),
            dict(
                id="retained-fr",
                book_id="rss-book",
                track_id="track",
                source_revision="c" * 64,
                transcript_revision="d" * 64,
                language="fr",
                storage_key="private/new.srt",
                segment_count=25,
                created_at=T0,
                updated_at=T0,
            ),
        ],
    )
    return table


def rows(connection, table):
    return connection.execute(sa.select(table).order_by(table.c.id)).all()


def exercise_conversion(connection):
    prior = seed_prior(connection)
    before = rows(connection, prior)
    old_indexes = sa.inspect(connection).get_indexes(prior.name)
    revision = migration()
    assert revision.down_revision == "f9c2d5e7a081"
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
        revision.upgrade()  # Current-table Desktop baselines are idempotent too.
    assert rows(connection, prior) == before
    assert [
        index
        for index in sa.inspect(connection).get_indexes(prior.name)
        if index["name"] != "uq_apt_selection_scope"
    ] == old_indexes
    assert (
        connection.scalar(
            sa.text("SELECT count(*) FROM audiobook_transcript_selections")
        )
        == 0
    )
    assert (
        connection.scalar(
            sa.text("SELECT count(*) FROM audiobook_transcript_documents")
        )
        == 0
    )
    assert (
        connection.scalar(
            sa.text(
                "SELECT count(*) FROM audiobook_prepared_transcripts WHERE document_id IS NOT NULL"
            )
        )
        == 0
    )
    metadata = sa.MetaData()
    metadata.reflect(connection)
    documents = metadata.tables["audiobook_transcript_documents"]
    publications = metadata.tables[prior.name]
    choices = metadata.tables["audiobook_transcript_selections"]
    savepoint = connection.begin_nested()
    try:
        connection.execute(
            documents.insert().values(
                id=EMPTY_DOCUMENT_ID,
                format_version=1,
                content_json=EMPTY_DOCUMENT_JSON,
                segment_count=0,
                size_bytes=len(EMPTY_DOCUMENT_JSON.encode("utf-8")),
            )
        )
        identity = dict(
            book_id="managed-" + "long-book-" * 20,
            track_id="chapter-one",
            source_revision="f" * 64,
            language="und",
        )
        connection.execute(
            publications.insert(),
            [
                dict(
                    id="first",
                    **identity,
                    transcript_revision="1" * 64,
                    document_id=EMPTY_DOCUMENT_ID,
                    storage_key=None,
                ),
                dict(
                    id="replacement",
                    **identity,
                    transcript_revision="2" * 64,
                    document_id=EMPTY_DOCUMENT_ID,
                    storage_key=None,
                ),
            ],
        )
        connection.execute(
            choices.insert(),
            [
                dict(user_id="alice", **identity, publication_id="first"),
                dict(user_id="bob", **identity, publication_id="replacement"),
            ],
        )
        assert connection.scalar(sa.select(sa.func.count()).select_from(documents)) == 1
        assert connection.execute(
            sa.select(choices.c.user_id, choices.c.publication_id).order_by(
                choices.c.user_id
            )
        ).all() == [("alice", "first"), ("bob", "replacement")]
        # Downgrade may not destroy a document or a private choice, even though
        # legacy source files still exist for unrelated publications.
        with Operations.context(MigrationContext.configure(connection)):
            with pytest.raises(RuntimeError, match="coordinated backup recovery"):
                revision.downgrade()
        assert (
            connection.execute(
                sa.select(prior)
                .where(prior.c.id.in_(["retained-en", "retained-fr"]))
                .order_by(prior.c.id)
            ).all()
            == before
        )
    finally:
        savepoint.rollback()
    with Operations.context(MigrationContext.configure(connection)):
        revision.downgrade()
    assert rows(connection, prior) == before
    assert sa.inspect(connection).get_indexes(prior.name) == old_indexes
    with Operations.context(MigrationContext.configure(connection)):
        revision.upgrade()
    assert rows(connection, prior) == before


def engine_for(path):
    url = f"sqlite+aiosqlite:///{path.as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    return engine


async def assert_integrity(connection):
    assert await connection.scalar(sa.text("PRAGMA foreign_keys")) == 1
    assert await connection.scalar(sa.text("PRAGMA quick_check")) == "ok"
    assert (
        await connection.execute(sa.text("PRAGMA foreign_key_check"))
    ).first() is None


@pytest.mark.asyncio
async def test_nonempty_sqlite_transcript_conversion_and_guarded_roundtrip(tmp_path):
    engine = engine_for(tmp_path / "transcripts.db")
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
async def test_desktop_18_preserves_legacy_artifacts_and_rolls_back_reopens_replays(
    tmp_path, failure, monkeypatch
):
    # This historical conversion's assertions stop at its immutable ledger entry;
    # latest-prefix conversion is exercised separately by subsequent revisions.
    monkeypatch.setattr(
        local_schema,
        "LOCAL_SCHEMA_REVISIONS",
        tuple(row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 18),
    )
    engine = engine_for(tmp_path / "desktop.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            table = await connection.run_sync(seed_prior)
            before = await connection.run_sync(lambda c: rows(c, table))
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
                    if n < 18
                ],
            )
        if failure:

            def inject(_conn, _cursor, statement, parameters, _context, _many):
                rejected = (
                    "CREATE TABLE audiobook_transcript_selections" in statement
                    if failure == "table"
                    else "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 18
                )
                if rejected:
                    raise RuntimeError("injected transcript conversion failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected transcript"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            await engine.dispose()
            async with engine.connect() as connection:
                assert await connection.run_sync(lambda c: rows(c, table)) == before
                assert (
                    await connection.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 17
                )
                names = await connection.run_sync(
                    lambda c: sa.inspect(c).get_table_names()
                )
                assert "audiobook_transcript_documents" not in names
                assert "audiobook_transcript_selections" not in names
                await assert_integrity(connection)
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            assert await connection.run_sync(lambda c: rows(c, table)) == before
            assert (
                await connection.execute(
                    sa.text(
                        "SELECT revision, name FROM local_schema_migrations ORDER BY revision DESC LIMIT 1"
                    )
                )
            ).one() == REVISION
            assert (
                await connection.scalar(
                    sa.text("SELECT count(*) FROM audiobook_transcript_selections")
                )
                == 0
            )
            await assert_integrity(connection)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_transcript_replacement_refuses_business_connection(tmp_path):
    engine = engine_for(tmp_path / "unsafe.db")
    try:
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(seed_prior)
        async with engine.begin() as connection:

            def unsafe(conn):
                with Operations.context(MigrationContext.configure(conn)):
                    migration().upgrade()

            with pytest.raises(RuntimeError, match="exclusive SQLite schema owner"):
                await connection.run_sync(unsafe)
            await assert_integrity(connection)
    finally:
        await engine.dispose()
