"""Freeze Reading target identity and retain original aggregate history.

Revision ID: c752d9e3ba14
Revises: b641c8f2a903
"""

from alembic import op

from app.db.reading_target_review_v1 import (
    downgrade_reading_target_review_v1,
    upgrade_reading_target_review_v1,
)

revision = "c752d9e3ba14"
down_revision = "b641c8f2a903"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_reading_target_review_v1(op.get_bind())


def downgrade() -> None:
    downgrade_reading_target_review_v1(op.get_bind())
