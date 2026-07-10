import importlib.util
from pathlib import Path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text


def _load_migration_module():
    path = (
        Path(__file__).parent.parent
        / "alembic"
        / "versions"
        / "b5d8f1a2c3e4_add_vocabulary_title_snapshots.py"
    )
    spec = importlib.util.spec_from_file_location("vocabulary_title_migration", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_title_snapshot_migration_adds_columns_and_backfills_indexed_rows(
    monkeypatch,
):
    engine = create_engine("sqlite://")
    migration = _load_migration_module()

    with engine.begin() as connection:
        connection.execute(
            text(
                """
                CREATE TABLE source_items (
                    id INTEGER PRIMARY KEY,
                    title TEXT NOT NULL
                )
                """
            )
        )
        connection.execute(
            text(
                """
                CREATE TABLE source_item_units (
                    id INTEGER PRIMARY KEY,
                    source_item_id INTEGER NOT NULL,
                    source_id TEXT NOT NULL,
                    source_type TEXT NOT NULL,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL
                )
                """
            )
        )
        connection.execute(
            text(
                """
                CREATE TABLE vocab_learning_logs (
                    id INTEGER PRIMARY KEY,
                    source_id TEXT,
                    source_type TEXT NOT NULL
                )
                """
            )
        )
        connection.execute(
            text("INSERT INTO source_items (id, title) VALUES (1, 'Example Book')")
        )
        connection.execute(
            text(
                """
                INSERT INTO source_item_units
                    (id, source_item_id, source_id, source_type, title, status)
                VALUES
                    (1, 1, 'epub:book@u2:0', 'epub', 'Chapter One', 'active')
                """
            )
        )
        connection.execute(
            text(
                """
                INSERT INTO vocab_learning_logs (id, source_id, source_type)
                VALUES
                    (1, 'epub:book@u2:0', 'epub'),
                    (2, 'epub:book:0', 'epub')
                """
            )
        )

        operations = Operations(MigrationContext.configure(connection))
        monkeypatch.setattr(migration, "op", operations)
        migration.upgrade()

        columns = {
            column["name"] for column in inspect(connection).get_columns(
                "vocab_learning_logs"
            )
        }
        rows = connection.execute(
            text(
                """
                SELECT id, source_title_snapshot, chapter_title_snapshot
                FROM vocab_learning_logs
                ORDER BY id
                """
            )
        ).all()

    assert {"source_title_snapshot", "chapter_title_snapshot"} <= columns
    assert rows == [
        (1, "Example Book", "Chapter One"),
        (2, None, None),
    ]
