"""Add bounded account email verification challenges.

Revision ID: c71d5e9fa123
Revises: b60c4d8e9012
"""

from alembic import op

from app.db.email_verification_v1 import (
    downgrade_email_verification_v1,
    upgrade_email_verification_v1,
)

revision = "c71d5e9fa123"
down_revision = "b60c4d8e9012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_email_verification_v1(op.get_bind())


def downgrade() -> None:
    downgrade_email_verification_v1(op.get_bind())
