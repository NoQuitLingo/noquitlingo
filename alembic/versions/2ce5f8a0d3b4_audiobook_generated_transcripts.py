"""Add verified recording evidence for compatible generated transcript reuse.

Revision ID: 2ce5f8a0d3b4
Revises: 1bd4e7f9c2a3
"""

from alembic import op

from app.db.audiobook_generated_transcripts_v1 import (
    downgrade_audiobook_generated_transcripts_v1,
    upgrade_audiobook_generated_transcripts_v1,
)

revision = "2ce5f8a0d3b4"
down_revision = "1bd4e7f9c2a3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_audiobook_generated_transcripts_v1(op.get_bind())


def downgrade() -> None:
    downgrade_audiobook_generated_transcripts_v1(op.get_bind())
