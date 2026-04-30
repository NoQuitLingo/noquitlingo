"""add content progress and activity

Revision ID: e4c0a9b7d6f2
Revises: d6e4a1b8c2f3
Create Date: 2026-04-30 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "e4c0a9b7d6f2"
down_revision: Union[str, Sequence[str], None] = "d6e4a1b8c2f3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "content_progress",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("anchor_kind", sa.Text(), nullable=False),
        sa.Column("anchor_index", sa.Integer(), nullable=False),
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
        sa.CheckConstraint(
            "anchor_kind IN ('sentence', 'page')",
            name="ck_content_progress_anchor_kind",
        ),
        sa.CheckConstraint(
            "anchor_index >= 0",
            name="ck_content_progress_anchor_index",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            name="uq_content_progress_user_source",
        ),
    )
    op.create_index("idx_content_progress_user", "content_progress", ["user_id"])
    op.create_index(
        "idx_content_progress_by_user_updated",
        "content_progress",
        ["user_id", "updated_at"],
    )
    op.create_index(
        "idx_content_progress_source",
        "content_progress",
        ["source_type", "source_id"],
    )

    op.create_table(
        "content_activity_daily",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("mode", sa.Text(), nullable=False),
        sa.Column("local_date", sa.Date(), nullable=False),
        sa.Column(
            "active_seconds",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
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
        sa.CheckConstraint(
            "mode IN ('reading', 'sentence_study')",
            name="ck_content_activity_daily_mode",
        ),
        sa.CheckConstraint(
            "active_seconds >= 0",
            name="ck_content_activity_daily_active_seconds",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            "mode",
            "local_date",
            name="uq_content_activity_daily_user_source_mode_date",
        ),
    )
    op.create_index(
        "idx_content_activity_daily_user_date",
        "content_activity_daily",
        ["user_id", "local_date"],
    )
    op.create_index(
        "idx_content_activity_daily_source",
        "content_activity_daily",
        ["source_type", "source_id"],
    )


def downgrade() -> None:
    op.drop_index("idx_content_activity_daily_source", table_name="content_activity_daily")
    op.drop_index(
        "idx_content_activity_daily_user_date",
        table_name="content_activity_daily",
    )
    op.drop_table("content_activity_daily")

    op.drop_index("idx_content_progress_source", table_name="content_progress")
    op.drop_index("idx_content_progress_by_user_updated", table_name="content_progress")
    op.drop_index("idx_content_progress_user", table_name="content_progress")
    op.drop_table("content_progress")
