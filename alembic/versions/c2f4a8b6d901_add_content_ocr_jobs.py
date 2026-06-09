"""add_content_ocr_jobs

Revision ID: c2f4a8b6d901
Revises: b1c2d3e4f506
Create Date: 2026-06-09 20:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c2f4a8b6d901"
down_revision: Union[str, Sequence[str], None] = "b1c2d3e4f506"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "content_ocr_jobs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("target_scope", sa.Text(), nullable=False),
        sa.Column("trigger", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("total_targets", sa.Integer(), nullable=False),
        sa.Column("processed_targets", sa.Integer(), nullable=False),
        sa.Column("ready_targets", sa.Integer(), nullable=False),
        sa.Column("no_text_targets", sa.Integer(), nullable=False),
        sa.Column("failed_targets", sa.Integer(), nullable=False),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("started_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("completed_at", sa.TIMESTAMP(timezone=True), nullable=True),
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
        op.f("ix_content_ocr_jobs_user_id"),
        "content_ocr_jobs",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_ocr_jobs_user_source",
        "content_ocr_jobs",
        ["user_id", "source_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_ocr_jobs_user_status",
        "content_ocr_jobs",
        ["user_id", "status"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("idx_content_ocr_jobs_user_status", table_name="content_ocr_jobs")
    op.drop_index("idx_content_ocr_jobs_user_source", table_name="content_ocr_jobs")
    op.drop_index(op.f("ix_content_ocr_jobs_user_id"), table_name="content_ocr_jobs")
    op.drop_table("content_ocr_jobs")
