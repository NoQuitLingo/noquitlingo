"""add_podcast_episode_feed_published_index

Revision ID: 8d7c3f2a1b90
Revises: 7f5e9d2c1a10
Create Date: 2026-04-26 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "8d7c3f2a1b90"
down_revision: Union[str, Sequence[str], None] = "7f5e9d2c1a10"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        "idx_podcast_episode_feed_published",
        "podcast_episodes",
        ["feed_id", "published_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "idx_podcast_episode_feed_published",
        table_name="podcast_episodes",
    )
