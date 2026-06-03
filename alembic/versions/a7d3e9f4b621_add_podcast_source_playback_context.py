"""add podcast source playback context

Revision ID: a7d3e9f4b621
Revises: f36a2c8b9012
Create Date: 2026-06-03 18:20:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a7d3e9f4b621"
down_revision: Union[str, Sequence[str], None] = "f36a2c8b9012"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "podcast_playback_contexts",
        sa.Column(
            "source_type",
            sa.String(length=20),
            server_default="single",
            nullable=False,
        ),
    )
    op.add_column(
        "podcast_playback_contexts",
        sa.Column("source_id", sa.Text(), nullable=True),
    )
    op.add_column(
        "podcast_playback_contexts",
        sa.Column(
            "order_mode",
            sa.String(length=20),
            server_default="ordered",
            nullable=False,
        ),
    )
    op.add_column(
        "podcast_playback_contexts",
        sa.Column("order_seed", sa.Text(), nullable=True),
    )
    op.add_column(
        "podcast_playback_contexts",
        sa.Column("source_order", sa.JSON(), nullable=True),
    )
    op.execute(
        """
        UPDATE podcast_playback_contexts
        SET
            source_type = CASE
                WHEN mode = 'playlist'
                    AND playlist_id IS NOT NULL
                    AND playlist_id NOT LIKE 'pl_default_queue_%'
                    THEN 'playlist'
                ELSE 'single'
            END,
            source_id = CASE
                WHEN mode = 'playlist'
                    AND playlist_id IS NOT NULL
                    AND playlist_id NOT LIKE 'pl_default_queue_%'
                    THEN playlist_id
                WHEN current_episode_id IS NOT NULL THEN CAST(current_episode_id AS TEXT)
                ELSE NULL
            END,
            order_mode = 'ordered',
            mode = CASE
                WHEN mode = 'playlist'
                    AND playlist_id LIKE 'pl_default_queue_%'
                    THEN 'single'
                ELSE mode
            END,
            playlist_id = CASE
                WHEN playlist_id LIKE 'pl_default_queue_%' THEN NULL
                ELSE playlist_id
            END
        """
    )
    op.create_index(
        "idx_podcast_playback_context_source",
        "podcast_playback_contexts",
        ["source_type", "source_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "idx_podcast_playback_context_source",
        table_name="podcast_playback_contexts",
    )
    op.drop_column("podcast_playback_contexts", "source_order")
    op.drop_column("podcast_playback_contexts", "order_seed")
    op.drop_column("podcast_playback_contexts", "order_mode")
    op.drop_column("podcast_playback_contexts", "source_id")
    op.drop_column("podcast_playback_contexts", "source_type")
