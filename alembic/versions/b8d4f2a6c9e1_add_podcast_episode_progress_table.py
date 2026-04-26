"""add_podcast_episode_progress_table

Revision ID: b8d4f2a6c9e1
Revises: a3e9b6c2d4f8
Create Date: 2026-04-26 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b8d4f2a6c9e1"
down_revision: Union[str, Sequence[str], None] = "a3e9b6c2d4f8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "podcast_episode_progress",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("resume_position_seconds", sa.Float(), nullable=False),
        sa.Column("furthest_position_seconds", sa.Float(), nullable=False),
        sa.Column("duration_seconds", sa.Float(), nullable=False),
        sa.Column("is_finished", sa.Boolean(), nullable=False),
        sa.Column("last_mode", sa.Text(), nullable=True),
        sa.Column("device_id", sa.String(), nullable=True),
        sa.Column("device_type", sa.String(), nullable=True),
        sa.Column("last_synced_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("playback_rate", sa.Float(), nullable=False),
        sa.Column(
            "created_at", sa.TIMESTAMP(timezone=True), server_default=sa.func.now()
        ),
        sa.Column(
            "updated_at", sa.TIMESTAMP(timezone=True), server_default=sa.func.now()
        ),
        sa.ForeignKeyConstraint(["episode_id"], ["podcast_episodes.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "episode_id", name="uq_podcast_episode_progress"),
    )
    op.create_index(
        op.f("ix_podcast_episode_progress_user_id"),
        "podcast_episode_progress",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_pep_user_episode",
        "podcast_episode_progress",
        ["user_id", "episode_id"],
        unique=False,
    )
    op.create_index(
        "idx_pep_user_updated",
        "podcast_episode_progress",
        ["user_id", "updated_at"],
        unique=False,
    )

    op.execute(
        """
        WITH user_rows AS (
            SELECT
                user_id,
                episode_id,
                current_position_seconds,
                is_finished,
                device_id,
                device_type,
                last_synced_at,
                playback_rate,
                created_at,
                updated_at
            FROM user_episode_states
        ),
        cursor_rows AS (
            SELECT
                user_id,
                content_id::integer AS episode_id,
                position_seconds,
                duration_seconds,
                is_finished,
                last_mode,
                created_at,
                updated_at
            FROM content_progress_cursors
            WHERE source_type = 'podcast'
              AND content_id ~ '^[0-9]+$'
        ),
        combined AS (
            SELECT
                COALESCE(s.user_id, c.user_id) AS user_id,
                COALESCE(s.episode_id, c.episode_id) AS episode_id,
                COALESCE(s.current_position_seconds, c.position_seconds, 0) AS resume_position_seconds,
                GREATEST(
                    0,
                    COALESCE(s.current_position_seconds, 0),
                    COALESCE(c.position_seconds, 0)
                ) AS furthest_position_seconds,
                COALESCE(s.is_finished, false) AS state_finished,
                COALESCE(c.is_finished, false) AS cursor_finished,
                c.duration_seconds AS cursor_duration_seconds,
                c.last_mode,
                s.device_id,
                s.device_type,
                s.last_synced_at,
                COALESCE(s.playback_rate, 1.0) AS playback_rate,
                LEAST(COALESCE(s.created_at, now()), COALESCE(c.created_at, now())) AS created_at,
                GREATEST(COALESCE(s.updated_at, now()), COALESCE(c.updated_at, now())) AS updated_at
            FROM user_rows s
            FULL OUTER JOIN cursor_rows c
                ON c.user_id = s.user_id
               AND c.episode_id = s.episode_id
        ),
        normalized AS (
            SELECT
                combined.user_id,
                combined.episode_id,
                GREATEST(0, combined.resume_position_seconds) AS resume_position_seconds,
                combined.furthest_position_seconds,
                GREATEST(
                    0,
                    COALESCE(NULLIF(combined.cursor_duration_seconds, 0), 0),
                    COALESCE(e.duration_seconds, 0)
                ) AS duration_seconds,
                combined.state_finished,
                combined.cursor_finished,
                combined.last_mode,
                combined.device_id,
                combined.device_type,
                combined.last_synced_at,
                combined.playback_rate,
                combined.created_at,
                combined.updated_at
            FROM combined
            JOIN podcast_episodes e ON e.id = combined.episode_id
            WHERE combined.user_id IS NOT NULL
        )
        INSERT INTO podcast_episode_progress (
            user_id,
            episode_id,
            resume_position_seconds,
            furthest_position_seconds,
            duration_seconds,
            is_finished,
            last_mode,
            device_id,
            device_type,
            last_synced_at,
            playback_rate,
            created_at,
            updated_at
        )
        SELECT
            user_id,
            episode_id,
            resume_position_seconds,
            furthest_position_seconds,
            duration_seconds,
            (
                state_finished
                OR cursor_finished
                OR (
                    furthest_position_seconds > 0
                    AND duration_seconds > 0
                    AND furthest_position_seconds / duration_seconds >= 0.99
                )
            ) AS is_finished,
            last_mode,
            device_id,
            device_type,
            last_synced_at,
            playback_rate,
            created_at,
            updated_at
        FROM normalized
        ON CONFLICT (user_id, episode_id) DO UPDATE SET
            resume_position_seconds = EXCLUDED.resume_position_seconds,
            furthest_position_seconds = GREATEST(
                podcast_episode_progress.furthest_position_seconds,
                EXCLUDED.furthest_position_seconds
            ),
            duration_seconds = GREATEST(
                podcast_episode_progress.duration_seconds,
                EXCLUDED.duration_seconds
            ),
            is_finished = podcast_episode_progress.is_finished OR EXCLUDED.is_finished,
            last_mode = COALESCE(EXCLUDED.last_mode, podcast_episode_progress.last_mode),
            device_id = COALESCE(EXCLUDED.device_id, podcast_episode_progress.device_id),
            device_type = COALESCE(EXCLUDED.device_type, podcast_episode_progress.device_type),
            last_synced_at = COALESCE(EXCLUDED.last_synced_at, podcast_episode_progress.last_synced_at),
            playback_rate = EXCLUDED.playback_rate,
            updated_at = GREATEST(podcast_episode_progress.updated_at, EXCLUDED.updated_at)
        """
    )


def downgrade() -> None:
    op.drop_index("idx_pep_user_updated", table_name="podcast_episode_progress")
    op.drop_index("idx_pep_user_episode", table_name="podcast_episode_progress")
    op.drop_index(
        op.f("ix_podcast_episode_progress_user_id"),
        table_name="podcast_episode_progress",
    )
    op.drop_table("podcast_episode_progress")
