"""Index exact text episode identities used by podcast statistics.

Revision ID: c37db45fa789
Revises: b26ca34ef678
"""

from alembic import op

from app.db.podcast_activity_identity_v1 import (
    downgrade_podcast_activity_identity_v1,
    upgrade_podcast_activity_identity_v1,
)

revision = "c37db45fa789"
down_revision = "b26ca34ef678"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_podcast_activity_identity_v1(op.get_bind())


def downgrade():
    downgrade_podcast_activity_identity_v1(op.get_bind())
