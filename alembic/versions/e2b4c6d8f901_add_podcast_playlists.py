"""add podcast playlists

Revision ID: e2b4c6d8f901
Revises: d1a7c5e9b4f2
Create Date: 2026-05-22 16:25:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "e2b4c6d8f901"
down_revision: Union[str, Sequence[str], None] = "d1a7c5e9b4f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "podcast_playlists",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_podcast_playlists_user_id",
        "podcast_playlists",
        ["user_id"],
    )
    op.create_index(
        "idx_podcast_playlist_user_updated",
        "podcast_playlists",
        ["user_id", "updated_at"],
    )

    op.create_table(
        "podcast_playlist_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("playlist_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column(
            "added_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["episode_id"],
            ["podcast_episodes.id"],
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["playlist_id"],
            ["podcast_playlists.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "playlist_id",
            "episode_id",
            name="uq_podcast_playlist_episode",
        ),
    )
    op.create_index(
        "idx_podcast_playlist_item_position",
        "podcast_playlist_items",
        ["playlist_id", "position"],
    )


def downgrade() -> None:
    op.drop_index(
        "idx_podcast_playlist_item_position",
        table_name="podcast_playlist_items",
    )
    op.drop_table("podcast_playlist_items")
    op.drop_index(
        "idx_podcast_playlist_user_updated",
        table_name="podcast_playlists",
    )
    op.drop_index("idx_podcast_playlists_user_id", table_name="podcast_playlists")
    op.drop_table("podcast_playlists")
