import importlib.util
from pathlib import Path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError


def _load_migration_module():
    path = (
        Path(__file__).parent.parent
        / "alembic"
        / "versions"
        / "f7c3a9d1e5b8_make_generated_image_cache_unique.py"
    )
    spec = importlib.util.spec_from_file_location(
        "generated_image_unique_migration",
        path,
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _indexes_by_name(connection):
    return {
        index["name"]: index
        for index in inspect(connection).get_indexes("generated_images")
    }


def test_generated_image_migration_deduplicates_and_enforces_unique_key(monkeypatch):
    engine = create_engine("sqlite://")
    migration = _load_migration_module()

    with engine.begin() as connection:
        connection.execute(
            text(
                """
                CREATE TABLE generated_images (
                    id TEXT PRIMARY KEY,
                    word TEXT NOT NULL,
                    context_hash TEXT NOT NULL,
                    image_data BLOB NOT NULL,
                    created_at TIMESTAMP
                )
                """
            )
        )
        connection.execute(
            text(
                """
                CREATE INDEX ix_generated_images_word_context
                ON generated_images (word, context_hash)
                """
            )
        )
        connection.execute(
            text(
                """
                INSERT INTO generated_images
                    (id, word, context_hash, image_data, created_at)
                VALUES
                    ('empty', 'run', 'ctx', x'', '2026-08-01 00:00:00'),
                    ('valid-old', 'run', 'ctx', x'01', '2026-08-02 00:00:00'),
                    ('valid-new', 'run', 'ctx', x'02', '2026-08-03 00:00:00'),
                    ('other', 'jump', 'ctx', x'03', '2026-08-04 00:00:00')
                """
            )
        )

        operations = Operations(MigrationContext.configure(connection))
        monkeypatch.setattr(migration, "op", operations)
        migration.upgrade()

        rows = (
            connection.execute(text("SELECT id FROM generated_images ORDER BY id"))
            .scalars()
            .all()
        )
        assert rows == ["other", "valid-old"]

        indexes = _indexes_by_name(connection)
        assert "ix_generated_images_word_context" not in indexes
        assert indexes["ux_generated_images_word_context"]["unique"] == 1

        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    """
                    INSERT INTO generated_images
                        (id, word, context_hash, image_data, created_at)
                    VALUES ('duplicate', 'run', 'ctx', x'04', '2026-08-05 00:00:00')
                    """
                )
            )


def test_generated_image_migration_downgrade_restores_non_unique_index(monkeypatch):
    engine = create_engine("sqlite://")
    migration = _load_migration_module()

    with engine.begin() as connection:
        connection.execute(
            text(
                """
                CREATE TABLE generated_images (
                    id TEXT PRIMARY KEY,
                    word TEXT NOT NULL,
                    context_hash TEXT NOT NULL,
                    image_data BLOB NOT NULL,
                    created_at TIMESTAMP
                )
                """
            )
        )
        connection.execute(
            text(
                """
                CREATE INDEX ix_generated_images_word_context
                ON generated_images (word, context_hash)
                """
            )
        )
        operations = Operations(MigrationContext.configure(connection))
        monkeypatch.setattr(migration, "op", operations)

        migration.upgrade()
        migration.downgrade()

        indexes = _indexes_by_name(connection)
        assert "ux_generated_images_word_context" not in indexes
        assert indexes["ix_generated_images_word_context"]["unique"] == 0
