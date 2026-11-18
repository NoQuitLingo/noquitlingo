"""Nonempty image DDL preserves exact bytes/cache metadata, never calls a provider."""

from datetime import UTC, datetime
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from uuid import UUID

from alembic.migration import MigrationContext
from alembic.operations import Operations
import pytest
import sqlalchemy as sa

from app.db import local_schema
from app.db.sqlite_schema_transaction import sqlite_schema_transaction
from tests.test_audiobook_transcript_migration import engine_for
from tests.test_managed_storage_migration import load_migration as managed_migration

TABLE = "generated_images"
REVISION = (23, "managed-generated-images-v1")
T0 = datetime(2026, 9, 1, 2, 3, 4, 567890, tzinfo=UTC)


def migration():
    path = (
        Path(__file__).parents[1]
        / "alembic/versions/5fb8c1d3a6e7_managed_generated_image_storage.py"
    )
    spec = spec_from_file_location(path.stem, path)
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def seed_prior(connection):
    metadata = sa.MetaData()
    images = sa.Table(
        TABLE,
        metadata,
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("word", sa.String(100), nullable=False),
        sa.Column("context_hash", sa.String(64), nullable=False),
        sa.Column("sentence", sa.Text(), nullable=False),
        sa.Column("image_prompt", sa.Text(), nullable=False),
        sa.Column("image_data", sa.LargeBinary(), nullable=False),
        sa.Column("mime_type", sa.String(20), nullable=False),
        sa.Column("model", sa.String(50), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Index("ix_generated_images_word", "word"),
        sa.Index("ix_generated_images_context_hash", "context_hash"),
        sa.Index(
            "ux_generated_images_word_context", "word", "context_hash", unique=True
        ),
    )
    metadata.create_all(connection)
    with Operations.context(MigrationContext.configure(connection)):
        managed_migration().upgrade()
    # DDL preserves even invalid/empty historical bytes for explicit operator
    # verification later; schema conversion must not treat them as cache garbage.
    for index, payload in enumerate(
        (b"\x00\xffretained\x00", b"", b"identical", b"identical"), 1
    ):
        connection.execute(
            images.insert().values(
                id=UUID(int=index),
                word=f"word-{index}",
                context_hash="c" * 16,
                sentence="Retained sentence 世界",
                image_prompt="Original prompt",
                image_data=payload,
                mime_type="image/png" if index % 2 else "image/webp",
                model="retained-model",
                created_at=T0,
            )
        )
    managed = sa.Table("managed_objects", sa.MetaData(), autoload_with=connection)
    connection.execute(
        managed.insert().values(
            id="a" * 32,
            sha256="b" * 64,
            size_bytes=9,
            backend="local",
            intent_json={"retained": True},
            receipt_json={"retained": True},
            state="ready",
            created_at=T0,
            updated_at=T0,
        )
    )


def snapshot(connection):
    columns = "id,word,context_hash,sentence,image_prompt,image_data,mime_type,model,created_at"
    return [
        tuple(row)
        for row in connection.execute(
            sa.text(f"SELECT {columns} FROM {TABLE} ORDER BY id")
        )
    ]


def upgrade(connection):
    with Operations.context(MigrationContext.configure(connection)):
        migration().upgrade()


def downgrade(connection):
    with Operations.context(MigrationContext.configure(connection)):
        migration().downgrade()


def assert_schema(connection):
    inspector = sa.inspect(connection)
    columns = {row["name"]: row for row in inspector.get_columns(TABLE)}
    assert columns["image_data"]["nullable"]
    assert columns["managed_object_id"]["nullable"]
    fk = next(
        row
        for row in inspector.get_foreign_keys(TABLE)
        if row["name"] == "fk_generated_images_object"
    )
    assert fk["referred_table"] == "managed_objects"
    assert fk["options"]["ondelete"] == "RESTRICT"
    assert "ck_generated_images_storage" in {
        row["name"] for row in inspector.get_check_constraints(TABLE)
    }
    indexes = {row["name"]: row for row in inspector.get_indexes(TABLE)}
    assert indexes["ux_generated_images_word_context"]["unique"]
    assert indexes.keys() >= {
        "ix_generated_images_word",
        "ix_generated_images_context_hash",
    }
    assert (
        connection.scalar(sa.text("SELECT count(*) FROM managed_object_references"))
        == 0
    )
    assert (
        connection.scalar(sa.text("SELECT count(*) FROM managed_object_publications"))
        == 0
    )


def exercise_constraints(connection):
    image = sa.Table(TABLE, sa.MetaData(), autoload_with=connection)
    for values in (
        {"image_data": None},
        {"managed_object_id": "a" * 32},
        {"managed_object_id": "b" * 32, "image_data": None},
    ):
        with pytest.raises(sa.exc.IntegrityError):
            with connection.begin_nested():
                connection.execute(
                    image.update().where(image.c.id == UUID(int=1)).values(**values)
                )
    connection.execute(
        image.update()
        .where(image.c.id == UUID(int=1))
        .values(
            image_data=None,
            managed_object_id="a" * 32,
        )
    )
    # Equal bytes can back multiple cache identities; the link is not unique.
    connection.execute(
        image.update()
        .where(image.c.id == UUID(int=2))
        .values(
            image_data=None,
            managed_object_id="a" * 32,
        )
    )
    with pytest.raises(sa.exc.IntegrityError):
        with connection.begin_nested():
            connection.execute(
                sa.text("DELETE FROM managed_objects WHERE id=:id"), {"id": "a" * 32}
            )
    with pytest.raises(sa.exc.IntegrityError):
        with connection.begin_nested():
            connection.execute(
                image.update().where(image.c.id == UUID(int=4)).values(word="word-3")
            )


@pytest.mark.asyncio
async def test_sqlite_conversion_roundtrip_preserves_all_bytes(tmp_path):
    engine = engine_for(tmp_path / "images.db")
    try:
        async with engine.begin() as connection:
            await connection.run_sync(seed_prior)
            before = await connection.run_sync(snapshot)
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(upgrade)
            await connection.run_sync(upgrade)  # Desktop baseline/replay is harmless.
            assert await connection.run_sync(snapshot) == before
            await connection.run_sync(assert_schema)
        await engine.dispose()
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(downgrade)
            assert await connection.run_sync(snapshot) == before
        async with sqlite_schema_transaction(engine) as connection:
            await connection.run_sync(upgrade)
        async with engine.begin() as connection:
            await connection.run_sync(exercise_constraints)
            assert (
                await connection.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
        with pytest.raises(RuntimeError, match="coordinated backup recovery"):
            async with sqlite_schema_transaction(engine) as connection:
                await connection.run_sync(downgrade)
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
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_conversion_requires_exclusive_sqlite_owner(tmp_path):
    engine = engine_for(tmp_path / "owner.db")
    try:
        async with engine.begin() as connection:
            await connection.run_sync(seed_prior)
            with pytest.raises(RuntimeError, match="exclusive SQLite schema owner"):
                await connection.run_sync(upgrade)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [None, "ddl", "ledger"])
async def test_desktop_existing_ledger_replays_without_image_loss(
    tmp_path, monkeypatch, failure
):
    monkeypatch.setattr(
        local_schema,
        "LOCAL_SCHEMA_REVISIONS",
        tuple(row for row in local_schema.LOCAL_SCHEMA_REVISIONS if row[0] <= 23),
    )
    engine = engine_for(tmp_path / "desktop.db")
    try:
        async with engine.begin() as connection:
            await connection.run_sync(seed_prior)
            before = await connection.run_sync(snapshot)
            await connection.execute(
                sa.text(
                    "CREATE TABLE local_schema_migrations (revision INTEGER PRIMARY KEY, "
                    "name TEXT NOT NULL UNIQUE, applied_at TEXT NOT NULL)"
                )
            )
            await connection.execute(
                sa.text(
                    "INSERT INTO local_schema_migrations VALUES (:n, :name, 'retained')"
                ),
                [
                    {"n": n, "name": name}
                    for n, name in local_schema.LOCAL_SCHEMA_REVISIONS
                    if n < 23
                ],
            )
        if failure:

            def inject(_connection, _cursor, statement, parameters, *_):
                if (
                    failure == "ddl"
                    and "ALTER TABLE _alembic_tmp_generated_images RENAME" in statement
                ) or (
                    failure == "ledger"
                    and "INSERT INTO local_schema_migrations" in statement
                    and parameters[0] == 23
                ):
                    raise RuntimeError("injected image conversion failure")

            sa.event.listen(engine.sync_engine, "before_cursor_execute", inject)
            try:
                with pytest.raises(RuntimeError, match="injected image conversion"):
                    await local_schema.ensure_local_sqlite_schema(engine)
            finally:
                sa.event.remove(engine.sync_engine, "before_cursor_execute", inject)
            await engine.dispose()
            async with engine.connect() as connection:
                assert await connection.run_sync(snapshot) == before
                assert (
                    await connection.scalar(
                        sa.text("SELECT max(revision) FROM local_schema_migrations")
                    )
                    == 22
                )
                assert "managed_object_id" not in await connection.run_sync(
                    lambda c: {row["name"] for row in sa.inspect(c).get_columns(TABLE)}
                )
                assert await connection.scalar(sa.text("PRAGMA foreign_keys")) == 1
                assert "_alembic_tmp_generated_images" not in await connection.run_sync(
                    lambda c: sa.inspect(c).get_table_names()
                )
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            assert await connection.run_sync(snapshot) == before
            await connection.run_sync(assert_schema)
            rows = (
                await connection.execute(
                    sa.text(
                        "SELECT revision,name,applied_at FROM local_schema_migrations ORDER BY revision"
                    )
                )
            ).all()
            assert [tuple(row[:2]) for row in rows] == list(
                local_schema.LOCAL_SCHEMA_REVISIONS
            )
            assert all(row[2] == "retained" for row in rows[:-1])
            assert (
                await connection.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_fresh_desktop_orm_baseline_needs_no_image_table_replacement(tmp_path):
    engine = engine_for(tmp_path / "fresh.db")
    replacements = []

    def observe(_connection, _cursor, statement, *_):
        if "_alembic_tmp_generated_images" in statement:
            replacements.append(statement)

    sa.event.listen(engine.sync_engine, "before_cursor_execute", observe)
    try:
        await local_schema.ensure_local_sqlite_schema(engine)
        await engine.dispose()
        await local_schema.ensure_local_sqlite_schema(engine)
        async with engine.connect() as connection:
            await connection.run_sync(assert_schema)
            assert (
                await connection.execute(sa.text("PRAGMA foreign_key_check"))
            ).first() is None
        assert replacements == []
    finally:
        sa.event.remove(engine.sync_engine, "before_cursor_execute", observe)
        await engine.dispose()
