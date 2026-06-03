"""add podcast playback contexts

Revision ID: f36a2c8b9012
Revises: e2b4c6d8f901
Create Date: 2026-06-02 16:30:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f36a2c8b9012"
down_revision: Union[str, Sequence[str], None] = "e2b4c6d8f901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "podcast_playback_contexts",
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("mode", sa.String(length=20), server_default="single", nullable=False),
        sa.Column("playlist_id", sa.Text(), nullable=True),
        sa.Column("current_episode_id", sa.Integer(), nullable=True),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["current_episode_id"],
            ["podcast_episodes.id"],
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["playlist_id"],
            ["podcast_playlists.id"],
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("user_id"),
    )
    op.create_index(
        "idx_podcast_playback_context_playlist",
        "podcast_playback_contexts",
        ["playlist_id"],
    )
    op.create_index(
        "idx_podcast_playback_context_episode",
        "podcast_playback_contexts",
        ["current_episode_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "idx_podcast_playback_context_episode",
        table_name="podcast_playback_contexts",
    )
    op.drop_index(
        "idx_podcast_playback_context_playlist",
        table_name="podcast_playback_contexts",
    )
    op.drop_table("podcast_playback_contexts")
