"""add pdf annotation metadata

Revision ID: f9a6c4d2e8b1
Revises: a9d4c7e2f103
Create Date: 2026-06-22 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f9a6c4d2e8b1"
down_revision: Union[str, Sequence[str], None] = "a9d4c7e2f103"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "content_annotations",
        sa.Column("coordinate_space", sa.Text(), nullable=True),
    )
    op.add_column("content_annotations", sa.Column("page_box", sa.Text(), nullable=True))
    op.add_column("content_annotations", sa.Column("page_width", sa.Float(), nullable=True))
    op.add_column("content_annotations", sa.Column("page_height", sa.Float(), nullable=True))
    op.add_column(
        "content_annotations",
        sa.Column("page_rotation", sa.Integer(), nullable=True),
    )
    op.add_column(
        "content_annotations",
        sa.Column("pdf_quad_points", sa.JSON(), nullable=True),
    )
    op.add_column("content_annotations", sa.Column("selector", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("content_annotations", "selector")
    op.drop_column("content_annotations", "pdf_quad_points")
    op.drop_column("content_annotations", "page_rotation")
    op.drop_column("content_annotations", "page_height")
    op.drop_column("content_annotations", "page_width")
    op.drop_column("content_annotations", "page_box")
    op.drop_column("content_annotations", "coordinate_space")
