"""add content annotations

Revision ID: a9d4c7e2f103
Revises: c3d9f2a8b6e1
Create Date: 2026-06-21 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a9d4c7e2f103"
down_revision: Union[str, Sequence[str], None] = "c3d9f2a8b6e1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "content_annotations",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("annotation_type", sa.Text(), nullable=False),
        sa.Column("page_index", sa.Integer(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("rects", sa.JSON(), nullable=False),
        sa.Column("color", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_content_annotations_user_id"),
        "content_annotations",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_annotations_user_source",
        "content_annotations",
        ["user_id", "source_type", "source_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_annotations_user_page",
        "content_annotations",
        ["user_id", "source_id", "page_index"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("idx_content_annotations_user_page", table_name="content_annotations")
    op.drop_index("idx_content_annotations_user_source", table_name="content_annotations")
    op.drop_index(op.f("ix_content_annotations_user_id"), table_name="content_annotations")
    op.drop_table("content_annotations")
