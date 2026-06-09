"""add_content_ocr_results

Revision ID: d3e5f7a9b102
Revises: c2f4a8b6d901
Create Date: 2026-06-09 21:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "d3e5f7a9b102"
down_revision: Union[str, Sequence[str], None] = "c2f4a8b6d901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "content_ocr_results",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("target_kind", sa.Text(), nullable=False),
        sa.Column("target_id", sa.Text(), nullable=False),
        sa.Column("target_index", sa.Integer(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("schema_version", sa.Text(), nullable=False),
        sa.Column("engine_signature", sa.Text(), nullable=False),
        sa.Column("normalization_signature", sa.Text(), nullable=False),
        sa.Column("result_json", sa.JSON(), nullable=False),
        sa.Column("generated_at", sa.TIMESTAMP(timezone=True), nullable=False),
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
        sa.UniqueConstraint(
            "user_id",
            "source_id",
            "target_kind",
            "target_id",
            "schema_version",
            "engine_signature",
            "normalization_signature",
            name="uq_content_ocr_results_versioned_target",
        ),
    )
    op.create_index(
        op.f("ix_content_ocr_results_user_id"),
        "content_ocr_results",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_ocr_results_lookup",
        "content_ocr_results",
        ["user_id", "source_id", "target_kind", "target_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_ocr_results_user_source",
        "content_ocr_results",
        ["user_id", "source_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("idx_content_ocr_results_user_source", table_name="content_ocr_results")
    op.drop_index("idx_content_ocr_results_lookup", table_name="content_ocr_results")
    op.drop_index(op.f("ix_content_ocr_results_user_id"), table_name="content_ocr_results")
    op.drop_table("content_ocr_results")
