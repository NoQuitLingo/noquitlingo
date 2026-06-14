"""drop user source subscriptions

Revision ID: a8d6f3b9c2e1
Revises: e1f2a3b4c5d6
Create Date: 2026-06-14 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a8d6f3b9c2e1"
down_revision: Union[str, None] = "e1f2a3b4c5d6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.drop_index(
        op.f("ix_user_source_subscriptions_user_id"),
        table_name="user_source_subscriptions",
    )
    op.drop_index(
        "idx_user_source_subscriptions_user_status",
        table_name="user_source_subscriptions",
    )
    op.drop_table("user_source_subscriptions")


def downgrade() -> None:
    op.create_table(
        "user_source_subscriptions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_db_id", sa.Integer(), nullable=False),
        sa.Column("status", sa.Text(), nullable=True),
        sa.Column("pinned", sa.Boolean(), nullable=True),
        sa.Column("last_opened_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=True,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=True,
        ),
        sa.ForeignKeyConstraint(["source_db_id"], ["content_sources.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "source_db_id",
            name="uq_user_source_subscriptions_user_source",
        ),
    )
    op.create_index(
        "idx_user_source_subscriptions_user_status",
        "user_source_subscriptions",
        ["user_id", "status"],
        unique=False,
    )
    op.create_index(
        op.f("ix_user_source_subscriptions_user_id"),
        "user_source_subscriptions",
        ["user_id"],
        unique=False,
    )
