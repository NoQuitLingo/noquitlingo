"""add source item units and content index states

Revision ID: d1a7c5e9b4f2
Revises: c8a4f2d9e6b1
Create Date: 2026-05-15 19:05:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "d1a7c5e9b4f2"
down_revision: Union[str, Sequence[str], None] = "c8a4f2d9e6b1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "source_item_units",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("source_item_id", sa.Integer(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("unit_index", sa.Integer(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("preview", sa.Text(), nullable=True),
        sa.Column("progress_unit", sa.Text(), nullable=False),
        sa.Column("progress_total", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("content_profile", sa.Text(), nullable=True),
        sa.Column("capabilities_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("detail_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
        sa.Column("indexed_generation", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("indexed_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.ForeignKeyConstraint(
            ["source_item_id"], ["source_items.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "source_item_id", "unit_index", name="uq_source_item_units_item_index"
        ),
    )
    op.create_index(
        "idx_source_item_units_source_id",
        "source_item_units",
        ["source_id"],
        unique=False,
    )
    op.create_index(
        "idx_source_item_units_item_status",
        "source_item_units",
        ["source_item_id", "status"],
        unique=False,
    )

    op.create_table(
        "content_index_states",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("scope", sa.Text(), nullable=False),
        sa.Column("generation", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("status", sa.Text(), nullable=False, server_default="idle"),
        sa.Column(
            "rerun_requested", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column("last_reason", sa.Text(), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column("stats_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("started_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("completed_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("scope", name="uq_content_index_states_scope"),
    )


def downgrade() -> None:
    op.drop_table("content_index_states")
    op.drop_index("idx_source_item_units_item_status", table_name="source_item_units")
    op.drop_index("idx_source_item_units_source_id", table_name="source_item_units")
    op.drop_table("source_item_units")
