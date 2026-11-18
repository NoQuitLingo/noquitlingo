"""Add normalized audiobook documents and private transcript selections.

Revision ID: 0ac3d6e8b192
Revises: f9c2d5e7a081
"""

from alembic import op

from app.db.audiobook_transcripts_v1 import (
    downgrade_audiobook_transcripts_v1,
    upgrade_audiobook_transcripts_v1,
)

revision = "0ac3d6e8b192"
down_revision = "f9c2d5e7a081"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_audiobook_transcripts_v1(op.get_bind())


def downgrade() -> None:
    downgrade_audiobook_transcripts_v1(op.get_bind())
