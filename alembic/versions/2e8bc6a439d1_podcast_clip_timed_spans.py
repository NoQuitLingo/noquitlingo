"""Add optional transcript timings to existing Podcast Clips.

Revision ID: 2e8bc6a439d1
Revises: 61ea8832dcf0
"""

from alembic import op
import sqlalchemy as sa

revision = "2e8bc6a439d1"
down_revision = "61ea8832dcf0"
branch_labels = None
depends_on = None
# A nullable column without a default needs no rewrite and old writers can omit it.
online_expand = True


def upgrade() -> None:
    op.add_column(
        "podcast_review_clips", sa.Column("timed_spans", sa.JSON(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("podcast_review_clips", "timed_spans")
