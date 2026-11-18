"""Retain independent episode-scoped Clip Review sessions.

Revision ID: b641c8f2a903
Revises: a53c81e7d902
"""

from alembic import op
from app.db.podcast_review_scope_v1 import (
    upgrade_podcast_review_scope_v1,
    downgrade_podcast_review_scope_v1,
)

revision = "b641c8f2a903"
down_revision = "a53c81e7d902"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_podcast_review_scope_v1(op.get_bind())


def downgrade() -> None:
    downgrade_podcast_review_scope_v1(op.get_bind())
