"""Persist the first Podcast episode import independently of subscriptions."""

from alembic import op

from app.db.podcast_episode_import_v1 import (
    downgrade_podcast_episode_import_v1,
    upgrade_podcast_episode_import_v1,
)

revision = "9d8c228ab84f"
down_revision = "5ea1e614d9c3"
branch_labels = None
depends_on = None
online_expand = True


def upgrade() -> None:
    upgrade_podcast_episode_import_v1(op.get_bind())


def downgrade() -> None:
    downgrade_podcast_episode_import_v1(op.get_bind())
