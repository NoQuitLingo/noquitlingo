"""Bind whole-item OCR jobs to the processed document bytes.

Revision ID: a7c1d4e5b906
Revises: f6b0c3d4a905
Create Date: 2026-09-08
"""

from alembic import op
import sqlalchemy as sa

revision = "a7c1d4e5b906"
down_revision = "f6b0c3d4a905"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Historical results/counts retain their meaning; their source bytes are
    # unknown and cannot be inferred from the document currently at that path.
    op.add_column(
        "content_ocr_jobs", sa.Column("document_revision", sa.Text(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("content_ocr_jobs", "document_revision")
