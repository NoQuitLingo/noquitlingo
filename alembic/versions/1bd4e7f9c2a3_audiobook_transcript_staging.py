"""Add operation-owned bounded transcript transport scratch.

Revision ID: 1bd4e7f9c2a3
Revises: 0ac3d6e8b192
"""

from alembic import op

from app.db.audiobook_transcript_staging_v1 import (
    downgrade_audiobook_transcript_staging_v1,
    upgrade_audiobook_transcript_staging_v1,
)

revision = "1bd4e7f9c2a3"
down_revision = "0ac3d6e8b192"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_audiobook_transcript_staging_v1(op.get_bind())


def downgrade() -> None:
    downgrade_audiobook_transcript_staging_v1(op.get_bind())
