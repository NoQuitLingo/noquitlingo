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
        / "f6a1c9d4e2b7_add_vocab_log_keyset_index.py"
    )
    spec = importlib.util.spec_from_file_location(
        "vocabulary_log_keyset_migration",
        path,
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _indexes_by_name(connection):
    return {
        index["name"]: index
        for index in inspect(connection).get_indexes("vocab_learning_logs")
    }


def test_vocabulary_log_keyset_migration_replaces_and_restores_recency_index(
    monkeypatch,
):
    engine = create_engine("sqlite://")
    migration = _load_migration_module()

    with engine.begin() as connection:
        connection.execute(
            text(
                """
                CREATE TABLE vocab_learning_logs (
                    id INTEGER PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    created_at TIMESTAMP NOT NULL
                )
                """
            )
        )
        connection.execute(
            text(
                """
                CREATE INDEX idx_vocab_log_user_created
                ON vocab_learning_logs (user_id, created_at)
                """
            )
        )

        operations = Operations(MigrationContext.configure(connection))
        monkeypatch.setattr(migration, "op", operations)
        migration.upgrade()

        upgraded_indexes = _indexes_by_name(connection)
        assert "idx_vocab_log_user_created" not in upgraded_indexes
        assert upgraded_indexes["idx_vocab_log_user_created_id"]["column_names"] == [
            "user_id",
            "created_at",
            "id",
        ]

        migration.downgrade()

        downgraded_indexes = _indexes_by_name(connection)
        assert "idx_vocab_log_user_created_id" not in downgraded_indexes
        assert downgraded_indexes["idx_vocab_log_user_created"]["column_names"] == [
            "user_id",
            "created_at",
        ]
