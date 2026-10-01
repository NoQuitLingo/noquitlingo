# ruff: noqa: F811 -- shared isolated SQLite/PostgreSQL fixture owner
"""Frozen asset-backed d1 admission without inferred publication history."""

from datetime import UTC, datetime

import pytest
import sqlalchemy as sa

from app.db.audiobook_transcripts_v1 import (
    downgrade_audiobook_transcripts_v1,
    upgrade_audiobook_transcripts_v1,
)
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration
PUBLICATIONS = "audiobook_prepared_transcripts"
ASSETS = "audiobook_audio_assets"
SOURCES = "audiobook_audio_sources"
REVISION_INDEX = "uq_audiobook_prepared_transcripts_revision"
SOURCE_HASH = "a" * 64
BYTE_HASH = "b" * 64


def schema_transaction(engine):
    return (
        sqlite_schema_transaction(engine)
        if engine.dialect.name == "sqlite"
        else engine.begin()
    )


def seed_legacy(connection, *, sources=True, populated=False, malformed=None):
    metadata = sa.MetaData()
    assets = sa.Table(
        ASSETS,
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column("source_revision", sa.String(64), nullable=False),
        sa.Column("media_revision", sa.String(64), nullable=False),
    )
    if sources:
        aliases = sa.Table(
            SOURCES,
            metadata,
            sa.Column("id", sa.Text, primary_key=True),
            sa.Column(
                "audio_asset_id",
                sa.Text,
                sa.ForeignKey(f"{ASSETS}.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("book_id", sa.String(80), nullable=False),
            sa.Column("track_id", sa.String(80), nullable=False),
            sa.Column("source_revision", sa.String(64), nullable=False),
        )
    table = sa.Table(
        PUBLICATIONS,
        metadata,
        sa.Column("id", sa.Text, primary_key=True),
        sa.Column(
            "audio_asset_id",
            sa.Text,
            sa.ForeignKey(f"{ASSETS}.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("book_id", sa.String(80), nullable=False),
        sa.Column("track_id", sa.String(80), nullable=False),
        sa.Column("media_revision", sa.String(64), nullable=False),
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
        sa.UniqueConstraint(
            "audio_asset_id",
            "language" if malformed != "constraint" else "track_id",
            name="uq_audiobook_prepared_transcripts_asset_language",
        ),
        sa.Index(
            REVISION_INDEX,
            "book_id",
            "track_id",
            "media_revision",
            "transcript_revision",
            unique=True,
        ),
        sa.Index(
            "idx_audiobook_prepared_transcripts_track",
            "book_id",
            "track_id",
            "created_at",
        ),
    )
    if malformed == "hybrid":
        table.append_column(sa.Column("source_revision", sa.String(64)))
    metadata.create_all(connection)
    connection.execute(
        assets.insert().values(
            id="asset", source_revision=SOURCE_HASH, media_revision=BYTE_HASH
        )
    )
    if sources:
        connection.execute(
            aliases.insert().values(
                id="alias",
                audio_asset_id="asset",
                book_id="book",
                track_id="track",
                source_revision=SOURCE_HASH,
            )
        )
    if populated:
        connection.execute(
            table.insert().values(
                id="historical",
                audio_asset_id="asset",
                book_id="book",
                track_id="track",
                media_revision=BYTE_HASH,
                transcript_revision="c" * 64,
                language="en",
                storage_key="synthetic/history.srt",
                segment_count=3,
                created_at=datetime(2026, 1, 1, tzinfo=UTC),
                updated_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )


def snapshot(connection):
    inspector = sa.inspect(connection)
    result = {}
    for name in sorted(inspector.get_table_names()):
        table = sa.Table(name, sa.MetaData(), autoload_with=connection)
        columns = inspector.get_columns(name)
        result[name] = (
            [dict(column, type=str(column["type"])) for column in columns],
            inspector.get_pk_constraint(name),
            inspector.get_foreign_keys(name),
            inspector.get_unique_constraints(name),
            inspector.get_indexes(name),
            inspector.get_check_constraints(name),
            connection.execute(
                sa.select(table).order_by(*table.primary_key.columns)
            ).all(),
        )
    return result


def assert_source_shape(connection, *, normalized):
    inspector = sa.inspect(connection)
    columns = {column["name"] for column in inspector.get_columns(PUBLICATIONS)}
    assert "source_revision" in columns
    assert not columns.intersection({"audio_asset_id", "media_revision"})
    assert ("document_id" in columns) is normalized
    indexes = {row["name"]: row for row in inspector.get_indexes(PUBLICATIONS)}
    assert indexes[REVISION_INDEX]["unique"]
    assert indexes[REVISION_INDEX]["column_names"] == [
        "book_id",
        "track_id",
        "source_revision",
        "language",
        "transcript_revision",
    ]
    assert indexes["idx_audiobook_prepared_transcripts_track"]["column_names"] == [
        "book_id",
        "track_id",
        "created_at",
    ]
    assert "uq_audiobook_prepared_transcripts_asset_language" not in {
        row["name"] for row in inspector.get_unique_constraints(PUBLICATIONS)
    }
    foreign_keys = inspector.get_foreign_keys(PUBLICATIONS)
    assert [row["referred_table"] for row in foreign_keys] == (
        ["audiobook_transcript_documents"] if normalized else []
    )
    if normalized:
        assert foreign_keys[0]["constrained_columns"] == ["document_id"]
        assert foreign_keys[0]["options"]["ondelete"] == "RESTRICT"
        selection_fk = inspector.get_foreign_keys("audiobook_transcript_selections")
        assert selection_fk[0]["referred_columns"] == [
            "id",
            "book_id",
            "track_id",
            "source_revision",
            "language",
        ]


@pytest.mark.asyncio
async def test_empty_asset_schema_repairs_preserves_evidence_and_downgrades(
    library_database,
):
    engine, _ = library_database

    def exercise(connection):
        seed_legacy(connection)
        evidence = snapshot(connection)
        upgrade_audiobook_transcripts_v1(connection)
        assert_source_shape(connection, normalized=True)
        after = snapshot(connection)
        assert {name: after[name] for name in (ASSETS, SOURCES)} == {
            name: evidence[name] for name in (ASSETS, SOURCES)
        }
        upgrade_audiobook_transcripts_v1(connection)
        assert snapshot(connection) == after
        publications = sa.Table(PUBLICATIONS, sa.MetaData(), autoload_with=connection)
        connection.execute(
            publications.insert().values(
                id="source-only",
                book_id="book",
                track_id="track",
                source_revision=SOURCE_HASH,
                transcript_revision="c" * 64,
                language="en",
                storage_key="synthetic/new.srt",
            )
        )
        downgrade_audiobook_transcripts_v1(connection)
        assert_source_shape(connection, normalized=False)
        final = snapshot(connection)
        assert set(final) == set(evidence)
        assert final[ASSETS] == evidence[ASSETS]
        assert final[SOURCES] == evidence[SOURCES]
        assert (
            connection.scalar(sa.text(f"SELECT source_revision FROM {PUBLICATIONS}"))
            == SOURCE_HASH
        )

    async with schema_transaction(engine) as connection:
        await connection.run_sync(exercise)


@pytest.mark.asyncio
@pytest.mark.parametrize("sources", [False, True])
async def test_populated_asset_history_refuses_without_any_ddl(
    library_database, sources
):
    engine, _ = library_database

    def exercise(connection):
        seed_legacy(connection, sources=sources, populated=True)
        before = snapshot(connection)
        assert SOURCE_HASH != BYTE_HASH
        with pytest.raises(RuntimeError, match="reviewed history conversion"):
            upgrade_audiobook_transcripts_v1(connection)
        assert snapshot(connection) == before
        assert not {
            "audiobook_transcript_documents",
            "audiobook_transcript_selections",
        }.intersection(before)

    async with schema_transaction(engine) as connection:
        await connection.run_sync(exercise)


@pytest.mark.asyncio
@pytest.mark.parametrize("malformed", ["hybrid", "constraint"])
async def test_unknown_legacy_shape_refuses_before_ddl(library_database, malformed):
    engine, _ = library_database

    def exercise(connection):
        seed_legacy(connection, malformed=malformed)
        before = snapshot(connection)
        with pytest.raises(
            RuntimeError, match="Unsupported historical audiobook transcript"
        ):
            upgrade_audiobook_transcripts_v1(connection)
        assert snapshot(connection) == before

    async with schema_transaction(engine) as connection:
        await connection.run_sync(exercise)


@pytest.mark.asyncio
async def test_failed_transaction_rolls_back_entire_legacy_repair(library_database):
    engine, _ = library_database
    async with schema_transaction(engine) as connection:
        await connection.run_sync(seed_legacy)
        before = await connection.run_sync(snapshot)
    with pytest.raises(RuntimeError, match="synthetic transaction failure"):
        async with schema_transaction(engine) as connection:
            await connection.run_sync(upgrade_audiobook_transcripts_v1)
            await connection.run_sync(
                lambda conn: assert_source_shape(conn, normalized=True)
            )
            raise RuntimeError("synthetic transaction failure")
    async with engine.begin() as connection:
        assert await connection.run_sync(snapshot) == before
