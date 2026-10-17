"""Permanent account erasure receipts and owner-write fences.

Revision ID: a4f8d2c6e901
Revises: 93fcf507213a
"""

from alembic import op
from app.db.account_deletion_v1 import (
    upgrade_account_deletion_v1,
    downgrade_account_deletion_v1,
)

revision = "a4f8d2c6e901"
down_revision = "93fcf507213a"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_account_deletion_v1(op.get_bind())


def downgrade():
    downgrade_account_deletion_v1(op.get_bind())
