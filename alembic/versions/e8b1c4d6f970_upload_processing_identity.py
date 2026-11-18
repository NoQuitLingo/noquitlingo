"""Persist an operation identity for each explicitly accepted upload generation.

Revision ID: e8b1c4d6f970
Revises: d7a0b3c5e869
"""

from alembic import op

from app.db.upload_processing_v1 import (
    downgrade_upload_processing_v1,
    upgrade_upload_processing_v1,
)

revision = "e8b1c4d6f970"
down_revision = "d7a0b3c5e869"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_upload_processing_v1(op.get_bind())


def downgrade() -> None:
    downgrade_upload_processing_v1(op.get_bind())
