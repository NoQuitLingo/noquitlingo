"""add force rescan to content ocr jobs

Revision ID: e1f2a3b4c5d6
Revises: d3e5f7a9b102
Create Date: 2026-06-10 13:05:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "e1f2a3b4c5d6"
down_revision: Union[str, None] = "d3e5f7a9b102"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "content_ocr_jobs",
        sa.Column("force_rescan", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("content_ocr_jobs", "force_rescan")
