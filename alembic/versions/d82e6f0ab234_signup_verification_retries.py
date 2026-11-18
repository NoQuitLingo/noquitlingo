"""Persist signup/security backoff and independent email retry deadlines.

Revision ID: d82e6f0ab234
Revises: c71d5e9fa123
"""

from alembic import op
from app.db.signup_verification_v2 import (
    downgrade_signup_verification_v2,
    upgrade_signup_verification_v2,
)

revision = "d82e6f0ab234"
down_revision = "c71d5e9fa123"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_signup_verification_v2(op.get_bind())


def downgrade() -> None:
    downgrade_signup_verification_v2(op.get_bind())
