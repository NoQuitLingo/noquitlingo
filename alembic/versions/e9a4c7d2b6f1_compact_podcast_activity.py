"""Compact Podcast listening activity into daily aggregates.

Revision ID: e9a4c7d2b6f1
Revises: d8f4a2c7e9b1
Create Date: 2026-08-26 12:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "e9a4c7d2b6f1"
down_revision: Union[str, Sequence[str], None] = "d8f4a2c7e9b1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_ACTIVITY_MODE_CONSTRAINT = "ck_content_activity_daily_mode"
_PODCAST_MODES_SQL = (
    "mode IN ('reading', 'sentence_study', 'youtube', "
    "'podcast_normal', 'podcast_intensive')"
)
_PREVIOUS_MODES_SQL = "mode IN ('reading', 'sentence_study', 'youtube')"


def _is_sqlite(connection: sa.Connection) -> bool:
    return connection.dialect.name == "sqlite"


def _set_activity_mode_constraint(
    connection: sa.Connection,
    expression: str,
) -> None:
    if _is_sqlite(connection):
        with op.batch_alter_table(
            "content_activity_daily",
            recreate="always",
        ) as batch_op:
            batch_op.drop_constraint(_ACTIVITY_MODE_CONSTRAINT, type_="check")
            batch_op.create_check_constraint(
                _ACTIVITY_MODE_CONSTRAINT,
                sa.text(expression),
            )
        return

    op.drop_constraint(
        _ACTIVITY_MODE_CONSTRAINT,
        "content_activity_daily",
        type_="check",
    )
    op.create_check_constraint(
        _ACTIVITY_MODE_CONSTRAINT,
        "content_activity_daily",
        sa.text(expression),
    )


def _backfill_session_timezones(connection: sa.Connection) -> None:
    if _is_sqlite(connection):
        connection.execute(
            sa.text(
                """
                UPDATE podcast_listening_sessions
                SET timezone = COALESCE(
                    (
                        SELECT practice_days.timezone
                        FROM practice_days
                        WHERE practice_days.user_id = podcast_listening_sessions.user_id
                        ORDER BY practice_days.local_date DESC
                        LIMIT 1
                    ),
                    'UTC'
                )
                """
            )
        )
        return

    connection.execute(
        sa.text(
            """
            UPDATE podcast_listening_sessions AS sessions
            SET timezone = COALESCE(
                (
                    SELECT practice_days.timezone
                    FROM practice_days
                    WHERE practice_days.user_id = sessions.user_id
                      AND EXISTS (
                          SELECT 1
                          FROM pg_timezone_names
                          WHERE pg_timezone_names.name = practice_days.timezone
                      )
                    ORDER BY practice_days.local_date DESC
                    LIMIT 1
                ),
                'UTC'
            )
            """
        )
    )


def _podcast_daily_total(connection: sa.Connection) -> int:
    return int(
        connection.execute(
            sa.text(
                """
                SELECT COALESCE(SUM(active_seconds), 0)
                FROM content_activity_daily
                WHERE source_type = 'podcast'
                  AND mode IN ('podcast_normal', 'podcast_intensive')
                """
            )
        ).scalar_one()
        or 0
    )


def _validate_v2_ledger(connection: sa.Connection) -> int:
    ledger = connection.execute(
        sa.text(
            """
            SELECT
                COALESCE(SUM(session_total), 0) AS session_total,
                COALESCE(SUM(delta_total), 0) AS delta_total,
                COALESCE(SUM(
                    CASE WHEN session_total <> delta_total THEN 1 ELSE 0 END
                ), 0) AS mismatch_count
            FROM (
                SELECT
                    sessions.id,
                    CAST(sessions.total_active_seconds AS BIGINT) AS session_total,
                    CAST(COALESCE(SUM(deltas.delta_seconds), 0) AS BIGINT)
                        AS delta_total
                FROM podcast_listening_sessions AS sessions
                LEFT JOIN podcast_listening_deltas AS deltas
                  ON deltas.session_id = sessions.id
                WHERE sessions.tracking_version = 2
                GROUP BY sessions.id, sessions.total_active_seconds
            ) AS per_session
            """
        )
    ).one()
    session_total = int(ledger[0] or 0)
    delta_total = int(ledger[1] or 0)
    mismatch_count = int(ledger[2] or 0)
    unexpected_nonzero_delta_count = int(
        connection.execute(
            sa.text(
                """
                SELECT COUNT(*)
                FROM podcast_listening_deltas AS deltas
                JOIN podcast_listening_sessions AS sessions
                  ON sessions.id = deltas.session_id
                WHERE sessions.tracking_version <> 2
                  AND deltas.delta_seconds <> 0
                """
            )
        ).scalar_one()
        or 0
    )
    if (
        session_total != delta_total
        or mismatch_count > 0
        or unexpected_nonzero_delta_count > 0
    ):
        raise RuntimeError(
            "Podcast v2 totals disagree; refusing to drop podcast_listening_deltas "
            f"(sessions={session_total}, deltas={delta_total}, "
            f"session_mismatches={mismatch_count}, "
            f"unexpected_nonzero_deltas={unexpected_nonzero_delta_count})"
        )
    return delta_total


def _backfill_postgresql(connection: sa.Connection) -> None:
    connection.execute(
        sa.text(
            """
            WITH delta_intervals AS (
                SELECT
                    deltas.id AS delta_id,
                    deltas.user_id,
                    deltas.episode_id,
                    deltas.delta_seconds,
                    sessions.timezone,
                    CASE
                        WHEN sessions.listening_mode = 'intensive'
                            THEN 'podcast_intensive'
                        ELSE 'podcast_normal'
                    END AS mode,
                    deltas.occurred_at
                        - make_interval(secs => deltas.delta_seconds)
                        AS interval_start,
                    deltas.occurred_at AS interval_end
                FROM podcast_listening_deltas AS deltas
                JOIN podcast_listening_sessions AS sessions
                  ON sessions.id = deltas.session_id
                WHERE sessions.tracking_version = 2
                  AND deltas.delta_seconds > 0
            ),
            dated_intervals AS (
                SELECT
                    intervals.*,
                    first_local_date + offsets.day_offset AS local_date,
                    ROW_NUMBER() OVER (
                        PARTITION BY intervals.delta_id
                        ORDER BY offsets.day_offset
                    ) AS segment_index,
                    COUNT(*) OVER (
                        PARTITION BY intervals.delta_id
                    ) AS segment_count
                FROM delta_intervals AS intervals
                CROSS JOIN LATERAL (
                    SELECT
                        timezone(
                            intervals.timezone,
                            intervals.interval_start
                        )::date AS first_local_date,
                        timezone(
                            intervals.timezone,
                            intervals.interval_end - interval '1 microsecond'
                        )::date AS last_local_date
                ) AS bounds
                CROSS JOIN LATERAL generate_series(
                    0,
                    bounds.last_local_date - bounds.first_local_date
                ) AS offsets(day_offset)
            ),
            exact_segments AS (
                SELECT
                    dated.*,
                    EXTRACT(EPOCH FROM GREATEST(
                        interval '0 seconds',
                        LEAST(
                            dated.interval_end,
                            ((dated.local_date + 1)::timestamp
                                AT TIME ZONE dated.timezone)
                        ) - GREATEST(
                            dated.interval_start,
                            (dated.local_date::timestamp
                                AT TIME ZONE dated.timezone)
                        )
                    )) AS exact_seconds
                FROM dated_intervals AS dated
            ),
            rounded_segments AS (
                SELECT
                    exact.*,
                    CASE
                        WHEN exact.segment_index < exact.segment_count
                            THEN LEAST(
                                exact.delta_seconds,
                                GREATEST(0, ROUND(exact.exact_seconds)::integer)
                            )
                        ELSE 0
                    END AS preceding_seconds
                FROM exact_segments AS exact
            ),
            allocated_segments AS (
                SELECT
                    rounded.*,
                    CASE
                        WHEN rounded.segment_index = rounded.segment_count
                            THEN rounded.delta_seconds - SUM(
                                rounded.preceding_seconds
                            ) OVER (PARTITION BY rounded.delta_id)
                        ELSE rounded.preceding_seconds
                    END AS segment_seconds
                FROM rounded_segments AS rounded
            )
            INSERT INTO content_activity_daily (
                user_id,
                source_type,
                source_id,
                mode,
                local_date,
                active_seconds,
                word_count_delta,
                created_at,
                updated_at
            )
            SELECT
                segments.user_id,
                'podcast',
                segments.episode_id::text,
                segments.mode,
                segments.local_date,
                SUM(segments.segment_seconds)::integer,
                0,
                now(),
                now()
            FROM allocated_segments AS segments
            WHERE segments.segment_seconds > 0
            GROUP BY
                segments.user_id,
                segments.episode_id,
                segments.mode,
                segments.local_date
            ON CONFLICT ON CONSTRAINT uq_content_activity_daily_user_source_mode_date
            DO UPDATE SET
                active_seconds = content_activity_daily.active_seconds
                    + EXCLUDED.active_seconds,
                updated_at = now()
            """
        )
    )
    connection.execute(
        sa.text(
            """
            INSERT INTO content_activity_daily (
                user_id,
                source_type,
                source_id,
                mode,
                local_date,
                active_seconds,
                word_count_delta,
                created_at,
                updated_at
            )
            SELECT
                sessions.user_id,
                'podcast',
                sessions.episode_id::text,
                CASE
                    WHEN sessions.listening_mode = 'intensive'
                        THEN 'podcast_intensive'
                    ELSE 'podcast_normal'
                END,
                timezone(sessions.timezone, sessions.started_at)::date,
                SUM(sessions.total_active_seconds)::integer,
                0,
                now(),
                now()
            FROM podcast_listening_sessions AS sessions
            WHERE sessions.tracking_version = 1
              AND sessions.total_active_seconds > 0
            GROUP BY
                sessions.user_id,
                sessions.episode_id,
                sessions.listening_mode,
                timezone(sessions.timezone, sessions.started_at)::date
            ON CONFLICT ON CONSTRAINT uq_content_activity_daily_user_source_mode_date
            DO UPDATE SET
                active_seconds = content_activity_daily.active_seconds
                    + EXCLUDED.active_seconds,
                updated_at = now()
            """
        )
    )


def _backfill_sqlite(connection: sa.Connection) -> None:
    connection.execute(
        sa.text(
            """
            INSERT INTO content_activity_daily (
                user_id,
                source_type,
                source_id,
                mode,
                local_date,
                active_seconds,
                word_count_delta,
                created_at,
                updated_at
            )
            SELECT
                deltas.user_id,
                'podcast',
                CAST(deltas.episode_id AS TEXT),
                CASE
                    WHEN sessions.listening_mode = 'intensive'
                        THEN 'podcast_intensive'
                    ELSE 'podcast_normal'
                END,
                date(deltas.occurred_at),
                SUM(deltas.delta_seconds),
                0,
                CURRENT_TIMESTAMP,
                CURRENT_TIMESTAMP
            FROM podcast_listening_deltas AS deltas
            JOIN podcast_listening_sessions AS sessions
              ON sessions.id = deltas.session_id
            WHERE sessions.tracking_version = 2
              AND deltas.delta_seconds > 0
            GROUP BY
                deltas.user_id,
                deltas.episode_id,
                sessions.listening_mode,
                date(deltas.occurred_at)
            ON CONFLICT(user_id, source_type, source_id, mode, local_date)
            DO UPDATE SET
                active_seconds = active_seconds + excluded.active_seconds,
                updated_at = CURRENT_TIMESTAMP
            """
        )
    )
    connection.execute(
        sa.text(
            """
            INSERT INTO content_activity_daily (
                user_id,
                source_type,
                source_id,
                mode,
                local_date,
                active_seconds,
                word_count_delta,
                created_at,
                updated_at
            )
            SELECT
                sessions.user_id,
                'podcast',
                CAST(sessions.episode_id AS TEXT),
                CASE
                    WHEN sessions.listening_mode = 'intensive'
                        THEN 'podcast_intensive'
                    ELSE 'podcast_normal'
                END,
                date(sessions.started_at),
                SUM(sessions.total_active_seconds),
                0,
                CURRENT_TIMESTAMP,
                CURRENT_TIMESTAMP
            FROM podcast_listening_sessions AS sessions
            WHERE sessions.tracking_version = 1
              AND sessions.total_active_seconds > 0
            GROUP BY
                sessions.user_id,
                sessions.episode_id,
                sessions.listening_mode,
                date(sessions.started_at)
            ON CONFLICT(user_id, source_type, source_id, mode, local_date)
            DO UPDATE SET
                active_seconds = active_seconds + excluded.active_seconds,
                updated_at = CURRENT_TIMESTAMP
            """
        )
    )


def _backfill_podcast_activity(connection: sa.Connection) -> None:
    if _is_sqlite(connection):
        _backfill_sqlite(connection)
    else:
        _backfill_postgresql(connection)


def _restore_v2_delta_ledger(connection: sa.Connection) -> None:
    if _is_sqlite(connection):
        connection.execute(
            sa.text(
                """
                INSERT INTO podcast_listening_deltas (
                    session_id,
                    user_id,
                    episode_id,
                    seq,
                    delta_seconds,
                    occurred_at,
                    ingest_source,
                    created_at
                )
                SELECT
                    id,
                    user_id,
                    episode_id,
                    0,
                    total_active_seconds,
                    COALESCE(last_server_ts, ended_at, started_at),
                    'daily_rollback',
                    CURRENT_TIMESTAMP
                FROM podcast_listening_sessions
                WHERE tracking_version = 2
                  AND total_active_seconds > 0
                """
            )
        )
        return

    connection.execute(
        sa.text(
            """
            WITH v1_daily AS (
                SELECT
                    sessions.user_id,
                    sessions.episode_id::text AS source_id,
                    CASE
                        WHEN sessions.listening_mode = 'intensive'
                            THEN 'podcast_intensive'
                        ELSE 'podcast_normal'
                    END AS mode,
                    timezone(sessions.timezone, sessions.started_at)::date
                        AS local_date,
                    SUM(sessions.total_active_seconds)::bigint AS active_seconds
                FROM podcast_listening_sessions AS sessions
                WHERE sessions.tracking_version = 1
                  AND sessions.total_active_seconds > 0
                GROUP BY
                    sessions.user_id,
                    sessions.episode_id,
                    sessions.listening_mode,
                    timezone(sessions.timezone, sessions.started_at)::date
            ),
            v2_daily AS (
                SELECT
                    activity.user_id,
                    activity.source_id::integer AS episode_id,
                    CASE
                        WHEN activity.mode = 'podcast_intensive'
                            THEN 'intensive'
                        ELSE 'normal'
                    END AS listening_mode,
                    activity.local_date,
                    (
                        activity.active_seconds
                        - COALESCE(v1_daily.active_seconds, 0)
                    )::integer AS delta_seconds
                FROM content_activity_daily AS activity
                LEFT JOIN v1_daily
                  ON v1_daily.user_id = activity.user_id
                 AND v1_daily.source_id = activity.source_id
                 AND v1_daily.mode = activity.mode
                 AND v1_daily.local_date = activity.local_date
                WHERE activity.source_type = 'podcast'
                  AND activity.mode IN (
                      'podcast_normal',
                      'podcast_intensive'
                  )
                  AND activity.active_seconds
                      > COALESCE(v1_daily.active_seconds, 0)
            ),
            daily_buckets AS (
                SELECT
                    daily.*,
                    COALESCE(
                        SUM(daily.delta_seconds) OVER (
                            PARTITION BY
                                daily.user_id,
                                daily.episode_id,
                                daily.listening_mode
                            ORDER BY daily.local_date
                            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                        ),
                        0
                    )::bigint AS start_offset,
                    SUM(daily.delta_seconds) OVER (
                        PARTITION BY
                            daily.user_id,
                            daily.episode_id,
                            daily.listening_mode
                        ORDER BY daily.local_date
                        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                    )::bigint AS end_offset
                FROM v2_daily AS daily
            ),
            session_buckets AS (
                SELECT
                    sessions.id AS session_id,
                    sessions.user_id,
                    sessions.episode_id,
                    sessions.listening_mode,
                    sessions.timezone,
                    COALESCE(
                        SUM(sessions.total_active_seconds) OVER (
                            PARTITION BY
                                sessions.user_id,
                                sessions.episode_id,
                                sessions.listening_mode
                            ORDER BY sessions.id
                            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                        ),
                        0
                    )::bigint AS start_offset,
                    SUM(sessions.total_active_seconds) OVER (
                        PARTITION BY
                            sessions.user_id,
                            sessions.episode_id,
                            sessions.listening_mode
                        ORDER BY sessions.id
                        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                    )::bigint AS end_offset
                FROM podcast_listening_sessions AS sessions
                WHERE sessions.tracking_version = 2
                  AND sessions.total_active_seconds > 0
            ),
            restored_intersections AS (
                SELECT
                    sessions.session_id,
                    daily.user_id,
                    daily.episode_id,
                    daily.local_date,
                    sessions.timezone,
                    (
                        LEAST(sessions.end_offset, daily.end_offset)
                        - GREATEST(sessions.start_offset, daily.start_offset)
                    )::integer AS delta_seconds
                FROM session_buckets AS sessions
                JOIN daily_buckets AS daily
                  ON daily.user_id = sessions.user_id
                 AND daily.episode_id = sessions.episode_id
                 AND daily.listening_mode = sessions.listening_mode
                 AND LEAST(sessions.end_offset, daily.end_offset)
                     > GREATEST(sessions.start_offset, daily.start_offset)
            ),
            restored_rows AS (
                SELECT
                    intersections.session_id,
                    intersections.user_id,
                    intersections.episode_id,
                    (-ROW_NUMBER() OVER (
                        PARTITION BY intersections.session_id
                        ORDER BY intersections.local_date
                    ))::integer AS seq,
                    intersections.delta_seconds,
                    (
                        intersections.local_date::timestamp + time '12:00'
                    ) AT TIME ZONE intersections.timezone AS occurred_at
                FROM restored_intersections AS intersections
            )
            INSERT INTO podcast_listening_deltas (
                session_id,
                user_id,
                episode_id,
                seq,
                delta_seconds,
                occurred_at,
                ingest_source,
                created_at
            )
            SELECT
                session_id,
                user_id,
                episode_id,
                seq,
                delta_seconds,
                occurred_at,
                'daily_rollback',
                CURRENT_TIMESTAMP
            FROM restored_rows
            """
        )
    )


def upgrade() -> None:
    connection = op.get_bind()
    _set_activity_mode_constraint(connection, _PODCAST_MODES_SQL)
    op.add_column(
        "podcast_listening_sessions",
        sa.Column(
            "timezone",
            sa.Text(),
            nullable=False,
            server_default=sa.text("'UTC'"),
        ),
    )
    _backfill_session_timezones(connection)

    previous_daily_total = _podcast_daily_total(connection)
    v2_delta_total = _validate_v2_ledger(connection)
    v1_session_total = int(
        connection.execute(
            sa.text(
                """
                SELECT COALESCE(SUM(total_active_seconds), 0)
                FROM podcast_listening_sessions
                WHERE tracking_version = 1
                """
            )
        ).scalar_one()
        or 0
    )

    _backfill_podcast_activity(connection)
    migrated_daily_total = _podcast_daily_total(connection)
    expected_daily_total = previous_daily_total + v1_session_total + v2_delta_total
    if migrated_daily_total != expected_daily_total:
        raise RuntimeError(
            "Podcast daily backfill total mismatch; refusing to drop ledger "
            f"(expected={expected_daily_total}, actual={migrated_daily_total})"
        )

    op.drop_table("podcast_listening_deltas")


def downgrade() -> None:
    connection = op.get_bind()
    op.create_table(
        "podcast_listening_deltas",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("delta_seconds", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("occurred_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("ingest_source", sa.String(length=20), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["episode_id"], ["podcast_episodes.id"]),
        sa.ForeignKeyConstraint(["session_id"], ["podcast_listening_sessions.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("session_id", "seq", name="uq_pld_session_seq"),
    )
    op.create_index(
        "idx_pld_user_occurred",
        "podcast_listening_deltas",
        ["user_id", "occurred_at"],
        unique=False,
    )
    _restore_v2_delta_ledger(connection)
    _validate_v2_ledger(connection)

    # The previous application reads Podcast time from the compatibility rows
    # above. Removing the new aggregate rows keeps a later re-upgrade idempotent.
    connection.execute(
        sa.text(
            """
            DELETE FROM content_activity_daily
            WHERE source_type = 'podcast'
              AND mode IN ('podcast_normal', 'podcast_intensive')
            """
        )
    )
    _set_activity_mode_constraint(connection, _PREVIOUS_MODES_SQL)

    if _is_sqlite(connection):
        with op.batch_alter_table(
            "podcast_listening_sessions",
            recreate="always",
        ) as batch_op:
            batch_op.drop_column("timezone")
    else:
        op.drop_column("podcast_listening_sessions", "timezone")
