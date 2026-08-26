import pytest
import sqlalchemy as sa
from tests.helpers.podcast_daily_activity_migration import (
    create_compact_podcast_parent_schema,
    load_compact_podcast_activity_migration,
    run_migration,
)


def test_upgrade_preserves_totals_in_daily_activity_and_drops_delta_ledger():
    migration = load_compact_podcast_activity_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        create_compact_podcast_parent_schema(connection)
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

        run_migration(connection, migration.upgrade)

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
    migration = load_compact_podcast_activity_migration()
    engine = sa.create_engine("sqlite://")
    with engine.begin() as connection:
        create_compact_podcast_parent_schema(connection)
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

        run_migration(connection, migration.upgrade)
        run_migration(connection, migration.downgrade)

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
