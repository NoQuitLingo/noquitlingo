"""Scope upload identity to its domain and persist explicit inclusion intent.

Revision ID: d7a0b3c5e869
Revises: c6f9a2b4d758
"""

from alembic import op

from app.db.upload_identity_v1 import (
    upgrade_upload_identity_v1,
    downgrade_upload_identity_v1,
)

revision = "d7a0b3c5e869"
down_revision = "c6f9a2b4d758"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_upload_identity_v1(op.get_bind())


def downgrade() -> None:
    downgrade_upload_identity_v1(op.get_bind())
