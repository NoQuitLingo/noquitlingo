"""Allow fixed recent captures without a Clip Plan.

Revision ID: a53c81e7d902
Revises: d48ec560b89a
"""

from alembic import op

from app.db.recent_podcast_clips_v1 import (
    downgrade_recent_podcast_clips_v1,
    upgrade_recent_podcast_clips_v1,
)

revision = "a53c81e7d902"
down_revision = "d48ec560b89a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_recent_podcast_clips_v1(op.get_bind())


def downgrade() -> None:
    downgrade_recent_podcast_clips_v1(op.get_bind())
