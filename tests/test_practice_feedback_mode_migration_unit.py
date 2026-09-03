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
        / "d4f8a1c2e703_rename_practice_feedback_mode.py"
    )
    spec = importlib.util.spec_from_file_location(
        "practice_feedback_mode_migration",
        path,
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _create_legacy_table(connection) -> None:
    connection.execute(
        text(
            """
            CREATE TABLE practice_settings (
                id INTEGER PRIMARY KEY,
                user_id TEXT NOT NULL,
                feedback_language TEXT NOT NULL,
                CONSTRAINT ck_practice_settings_feedback_language
                    CHECK (feedback_language IN ('zh', 'en', 'mixed'))
            )
            """
        )
    )
    connection.execute(
        text(
            """
            INSERT INTO practice_settings (id, user_id, feedback_language)
            VALUES (1, 'zh-user', 'zh'),
                   (2, 'en-user', 'en'),
                   (3, 'mixed-user', 'mixed')
            """
        )
    )


def test_practice_feedback_mode_migration_maps_values_and_round_trips(monkeypatch):
    engine = create_engine("sqlite://")
    migration = _load_migration_module()

    with engine.begin() as connection:
        _create_legacy_table(connection)
        operations = Operations(MigrationContext.configure(connection))
        monkeypatch.setattr(migration, "op", operations)

        migration.upgrade()

        columns = {
            column["name"]
            for column in inspect(connection).get_columns("practice_settings")
        }
        assert "feedback_mode" in columns
        assert "feedback_language" not in columns
        assert connection.execute(
            text("SELECT user_id, feedback_mode FROM practice_settings ORDER BY id")
        ).all() == [
            ("zh-user", "explanation"),
            ("en-user", "target"),
            ("mixed-user", "bilingual"),
        ]
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO practice_settings (id, user_id, feedback_mode) "
                    "VALUES (4, 'invalid', 'mixed')"
                )
            )

        migration.downgrade()

        columns = {
            column["name"]
            for column in inspect(connection).get_columns("practice_settings")
        }
        assert "feedback_language" in columns
        assert "feedback_mode" not in columns
        assert connection.execute(
            text("SELECT user_id, feedback_language FROM practice_settings ORDER BY id")
        ).all() == [
            ("zh-user", "zh"),
            ("en-user", "en"),
            ("mixed-user", "mixed"),
        ]
