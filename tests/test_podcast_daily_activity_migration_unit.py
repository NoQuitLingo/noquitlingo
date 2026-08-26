from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def _load_migration():
    path = (
        Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "e9a4c7d2b6f1_compact_podcast_activity.py"
    )
    spec = spec_from_file_location("compact_podcast_activity", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _create_parent_schema(connection: sa.Connection) -> None:
    metadata = sa.MetaData()
    sa.Table(
        "podcast_episodes",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
    )
    sa.Table(
        "podcast_listening_sessions",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("episode_id", sa.Integer, sa.ForeignKey("podcast_episodes.id")),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
        sa.Column("total_active_seconds", sa.Integer, nullable=False, default=0),
        sa.Column("tracking_version", sa.Integer, nullable=False, default=1),
        sa.Column(
            "listening_mode",
            sa.Text,
            nullable=False,
            server_default="normal",
        ),
        sa.Column("last_seq", sa.Integer, nullable=False, default=0),
        sa.Column("last_server_ts", sa.DateTime(timezone=True)),
    )
    sa.Table(
        "podcast_listening_deltas",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "session_id",
            sa.Integer,
            sa.ForeignKey("podcast_listening_sessions.id"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column(
            "episode_id",
            sa.Integer,
            sa.ForeignKey("podcast_episodes.id"),
            nullable=False,
        ),
        sa.Column("seq", sa.Integer, nullable=False),
        sa.Column("delta_seconds", sa.Integer, nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ingest_source", sa.String(20), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("session_id", "seq", name="uq_pld_session_seq"),
    )
    sa.Index(
        "idx_pld_user_occurred",
        metadata.tables["podcast_listening_deltas"].c.user_id,
        metadata.tables["podcast_listening_deltas"].c.occurred_at,
    )
    sa.Table(
        "content_activity_daily",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("mode", sa.Text, nullable=False),
        sa.Column("local_date", sa.Date, nullable=False),
        sa.Column("active_seconds", sa.Integer, nullable=False, default=0),
        sa.Column("word_count_delta", sa.Integer, nullable=False, default=0),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "mode IN ('reading', 'sentence_study', 'youtube')",
            name="ck_content_activity_daily_mode",
        ),
        sa.CheckConstraint(
            "active_seconds >= 0",
            name="ck_content_activity_daily_active_seconds",
        ),
        sa.UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            "mode",
            "local_date",
            name="uq_content_activity_daily_user_source_mode_date",
        ),
    )
    sa.Table(
        "practice_days",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("local_date", sa.Date, nullable=False),
        sa.Column("timezone", sa.Text, nullable=False),
    )
    metadata.create_all(connection)


def _run_migration(connection: sa.Connection, operation) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        operation()


def test_upgrade_preserves_totals_in_daily_activity_and_drops_delta_ledger():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        _create_parent_schema(connection)
        connection.execute(sa.text("INSERT INTO podcast_episodes (id) VALUES (7)"))
        connection.execute(
            sa.text(
                """
                INSERT INTO practice_days (id, user_id, local_date, timezone)
                VALUES (1, 'u1', '2026-01-03', 'UTC')
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO podcast_listening_sessions
                    (id, user_id, episode_id, started_at, ended_at,
                     total_active_seconds, tracking_version, last_seq, last_server_ts)
                VALUES
                    (1, 'u1', 7, '2026-01-01 12:00:00', '2026-01-01 12:00:10',
                     10, 2, 2, '2026-01-01 12:00:10'),
                    (2, 'u1', 7, '2026-01-02 12:00:00', '2026-01-02 12:00:20',
                     20, 1, 0, '2026-01-02 12:00:20')
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO podcast_listening_deltas
                    (id, session_id, user_id, episode_id, seq, delta_seconds,
                     occurred_at, ingest_source, created_at)
                VALUES
                    (1, 1, 'u1', 7, 1, 4, '2026-01-01 12:00:04', 'heartbeat', '2026-01-01 12:00:04'),
                    (2, 1, 'u1', 7, 2, 6, '2026-01-01 12:00:10', 'pause', '2026-01-01 12:00:10')
                """
            )
        )

        _run_migration(connection, migration.upgrade)

        inspector = sa.inspect(connection)
        assert "podcast_listening_deltas" not in inspector.get_table_names()
        assert "timezone" in {
            column["name"]
            for column in inspector.get_columns("podcast_listening_sessions")
        }
        assert connection.execute(
            sa.text(
                """
                SELECT local_date, mode, active_seconds
                FROM content_activity_daily
                WHERE source_type = 'podcast'
                ORDER BY local_date, mode
                """
            )
        ).all() == [
            ("2026-01-01", "podcast_normal", 10),
            ("2026-01-02", "podcast_normal", 20),
        ]
        assert (
            connection.execute(
                sa.text(
                    """
                SELECT SUM(active_seconds)
                FROM content_activity_daily
                WHERE source_type = 'podcast'
                """
                )
            ).scalar_one()
            == connection.execute(
                sa.text(
                    "SELECT SUM(total_active_seconds) FROM podcast_listening_sessions"
                )
            ).scalar_one()
        )


def test_downgrade_recreates_compact_v2_delta_compatibility_rows():
    migration = _load_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        _create_parent_schema(connection)
        connection.execute(sa.text("INSERT INTO podcast_episodes (id) VALUES (7)"))
        connection.execute(
            sa.text(
                """
                INSERT INTO podcast_listening_sessions
                    (id, user_id, episode_id, started_at, ended_at,
                     total_active_seconds, tracking_version, last_seq, last_server_ts)
                VALUES
                    (1, 'u1', 7, '2026-01-01 12:00:00', '2026-01-01 12:00:10',
                     10, 2, 2, '2026-01-01 12:00:10')
                """
            )
        )
        connection.execute(
            sa.text(
                """
                INSERT INTO podcast_listening_deltas
                    (id, session_id, user_id, episode_id, seq, delta_seconds,
                     occurred_at, ingest_source, created_at)
                VALUES
                    (1, 1, 'u1', 7, 1, 10, '2026-01-01 12:00:10', 'pause', '2026-01-01 12:00:10')
                """
            )
        )

        _run_migration(connection, migration.upgrade)
        _run_migration(connection, migration.downgrade)

        inspector = sa.inspect(connection)
        assert "podcast_listening_deltas" in inspector.get_table_names()
        assert "timezone" not in {
            column["name"]
            for column in inspector.get_columns("podcast_listening_sessions")
        }
        assert connection.execute(
            sa.text(
                """
                SELECT session_id, seq, delta_seconds, ingest_source
                FROM podcast_listening_deltas
                ORDER BY session_id, seq
                """
            )
        ).all() == [(1, 0, 10, "daily_rollback")]
        with pytest.raises(sa.exc.IntegrityError):
            connection.execute(
                sa.text(
                    """
                    INSERT INTO content_activity_daily (
                        user_id, source_type, source_id, mode, local_date,
                        active_seconds, word_count_delta, created_at, updated_at
                    ) VALUES (
                        'u1', 'podcast', '7', 'podcast_normal', '2026-01-01',
                        1, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                    )
                    """
                )
            )
