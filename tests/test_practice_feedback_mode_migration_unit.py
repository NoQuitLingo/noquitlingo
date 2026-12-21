from copy import deepcopy
from datetime import UTC, datetime
import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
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
    metadata = sa.MetaData()
    sa.Table(
        "user_preferences",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("namespace", sa.Text, nullable=False),
        sa.Column("schema_version", sa.Integer, nullable=False),
        sa.Column("preferences_json", sa.JSON, nullable=False),
        sa.Column("field_updated_at_json", sa.JSON, nullable=False),
        sa.Column("revision", sa.Integer, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "namespace"),
    )
    sa.Table(
        "practice_sessions",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("context_snapshot", sa.JSON),
    )
    metadata.create_all(connection)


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


def test_migration_preserves_support_locale_and_preference_sync_metadata(monkeypatch):
    migration = _load_migration_module()
    with create_engine("sqlite://").begin() as connection:
        _create_legacy_table(connection)
        monkeypatch.setattr(
            migration, "op", Operations(MigrationContext.configure(connection))
        )
        preferences = sa.Table(
            "user_preferences", sa.MetaData(), autoload_with=connection
        )
        now = datetime(2026, 8, 1, tzinfo=UTC)
        original = {
            "schema_version": 1,
            "revision": 7,
            "created_at": now,
            "updated_at": now,
            "field_updated_at_json": {"uiLocalePreference": now.isoformat()},
        }
        for user, namespace, values in [
            (
                "zh-user",
                "default",
                {"explanationLocale": "ja-JP", "uiLocalePreference": "ar-SA"},
            ),
            (
                "mixed-user",
                "default",
                {"explanationLocale": None, "readingWordWiseEnabled": True},
            ),
            ("mixed-user", "custom", {"explanationLocale": None}),
        ]:
            connection.execute(
                preferences.insert().values(
                    **original,
                    user_id=user,
                    namespace=namespace,
                    preferences_json=values,
                )
            )
        before = {
            (r.user_id, r.namespace): dict(r)
            for r in connection.execute(sa.select(preferences)).mappings()
        }
        migration.upgrade()
        after = {
            (r.user_id, r.namespace): dict(r)
            for r in connection.execute(sa.select(preferences)).mappings()
        }
        assert after[("zh-user", "default")] == before[("zh-user", "default")]
        assert after[("mixed-user", "custom")] == before[("mixed-user", "custom")]
        mixed = after[("mixed-user", "default")]
        assert mixed["preferences_json"] == {
            "explanationLocale": "zh-CN",
            "readingWordWiseEnabled": True,
        }
        assert mixed["revision"] == 8
        assert mixed["created_at"] == before[("mixed-user", "default")]["created_at"]
        assert mixed["field_updated_at_json"]["uiLocalePreference"] == now.isoformat()
        assert (
            datetime.fromisoformat(
                mixed["field_updated_at_json"]["explanationLocale"]
            ).tzinfo
            is not None
        )
        assert ("en-user", "default") not in after

        migration.downgrade()
        migration.upgrade()
        assert {
            (r.user_id, r.namespace): dict(r)
            for r in connection.execute(sa.select(preferences)).mappings()
        } == after


def test_migration_creates_only_missing_legacy_support_preferences(monkeypatch):
    migration = _load_migration_module()
    with create_engine("sqlite://").begin() as connection:
        _create_legacy_table(connection)
        monkeypatch.setattr(
            migration, "op", Operations(MigrationContext.configure(connection))
        )
        migration.upgrade()
        preferences = sa.Table(
            "user_preferences", sa.MetaData(), autoload_with=connection
        )
        rows = (
            connection.execute(sa.select(preferences).order_by(preferences.c.user_id))
            .mappings()
            .all()
        )
        assert [r["user_id"] for r in rows] == ["mixed-user", "zh-user"]
        for row in rows:
            assert row["namespace"] == "default"
            assert row["preferences_json"] == {"explanationLocale": "zh-CN"}
            assert row["revision"] == 1
            assert row["schema_version"] == 1
            assert set(row["field_updated_at_json"]) == {"explanationLocale"}


def test_migration_preserves_frozen_session_policy_and_payloads(monkeypatch):
    from app.api.routers.learning.practice import _session_language_policy

    migration = _load_migration_module()
    snapshots = [
        {
            "settings": {"feedback_language": value, "difficulty_preference": "core"},
            "request": {"synthetic": True},
        }
        for value in ("zh", "en", "mixed")
    ] + [
        {
            "settings": {"feedback_language": "mixed"},
            "language_policy": {
                "learning_language": "en",
                "explanation_locale": "fr-FR",
                "feedback_mode": "target",
            },
        },
        {
            "settings": {"feedback_mode": "explanation"},
            "language_policy": {
                "learning_language": "en",
                "explanation_locale": "ja-JP",
                "feedback_mode": "explanation",
            },
        },
        None,
        [],
        {"settings": None},
        {"settings": {"feedback_language": []}},
        {"settings": {"feedback_language": "unknown"}},
    ]
    originals = deepcopy(snapshots)
    with create_engine("sqlite://").begin() as connection:
        _create_legacy_table(connection)
        monkeypatch.setattr(
            migration, "op", Operations(MigrationContext.configure(connection))
        )
        sessions = sa.Table(
            "practice_sessions", sa.MetaData(), autoload_with=connection
        )
        connection.execute(
            sessions.insert(),
            [{"id": i + 1, "context_snapshot": s} for i, s in enumerate(snapshots)],
        )
        migration.upgrade()
        upgraded = list(
            connection.execute(
                sa.select(sessions.c.context_snapshot).order_by(sessions.c.id)
            ).scalars()
        )
        for i, (mode, locale) in enumerate(
            (("explanation", "zh-CN"), ("target", "en-US"), ("bilingual", "zh-CN"))
        ):
            assert _session_language_policy(
                SimpleNamespace(context_snapshot=upgraded[i], learning_language="en")
            ) == {
                "learning_language": "en",
                "explanation_locale": locale,
                "feedback_mode": mode,
            }
            assert upgraded[i]["request"] == originals[i]["request"]
            assert upgraded[i]["settings"] == {
                "feedback_mode": mode,
                "difficulty_preference": "core",
            }
        assert upgraded[3]["language_policy"] == originals[3]["language_policy"]
        assert upgraded[4:] == originals[4:]

        migration.downgrade()
        downgraded = list(
            connection.execute(
                sa.select(sessions.c.context_snapshot).order_by(sessions.c.id)
            ).scalars()
        )
        for i in range(4):
            assert downgraded[i]["settings"] == originals[i]["settings"]
            assert downgraded[i]["language_policy"] == upgraded[i]["language_policy"]
        migration.upgrade()
        assert (
            list(
                connection.execute(
                    sa.select(sessions.c.context_snapshot).order_by(sessions.c.id)
                ).scalars()
            )
            == upgraded
        )


def test_migration_updates_session_batches_beyond_first_page(monkeypatch):
    migration = _load_migration_module()
    with create_engine("sqlite://").begin() as connection:
        _create_legacy_table(connection)
        monkeypatch.setattr(
            migration, "op", Operations(MigrationContext.configure(connection))
        )
        sessions = sa.Table(
            "practice_sessions", sa.MetaData(), autoload_with=connection
        )
        connection.execute(
            sessions.insert(),
            [
                {
                    "id": i,
                    "context_snapshot": {"settings": {"feedback_language": "mixed"}},
                }
                for i in range(1, 503)
            ],
        )
        migration.upgrade()
        rows = list(
            connection.execute(sa.select(sessions.c.context_snapshot)).scalars()
        )
        assert len(rows) == 502
        assert all(r["language_policy"]["explanation_locale"] == "zh-CN" for r in rows)
