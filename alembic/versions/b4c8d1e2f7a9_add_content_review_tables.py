"""add_content_review_tables

Revision ID: b4c8d1e2f7a9
Revises: 4a9f2d7c6b31
Create Date: 2026-04-18 20:30:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b4c8d1e2f7a9"
down_revision: Union[str, Sequence[str], None] = "4a9f2d7c6b31"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "content_review_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("review_type", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("content_scope_id", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("subtitle", sa.Text(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
        sa.Column("current_stage", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("next_due_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("last_reviewed_at", sa.TIMESTAMP(timezone=True), nullable=True),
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
        sa.Column("metadata", sa.JSON(), nullable=False, server_default=sa.text("'{}'::json")),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "review_type",
            "content_scope_id",
            name="uq_content_review_item_scope",
        ),
    )
    op.create_index(
        "idx_content_review_user_type_due",
        "content_review_items",
        ["user_id", "review_type", "next_due_at"],
        unique=False,
    )
    op.create_index(
        "idx_content_review_user_status_updated",
        "content_review_items",
        ["user_id", "status", "updated_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_content_review_items_user_id"),
        "content_review_items",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "content_review_signals",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("review_item_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("signal_type", sa.Text(), nullable=False),
        sa.Column("signal_key", sa.Text(), nullable=False),
        sa.Column("sentence_index", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("sentence_text", sa.Text(), nullable=False),
        sa.Column("signal_text", sa.Text(), nullable=True),
        sa.Column("start_time_seconds", sa.Float(), nullable=True),
        sa.Column("end_time_seconds", sa.Float(), nullable=True),
        sa.Column("mark_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("review_fail_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_marked_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("last_review_failed_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("metadata", sa.JSON(), nullable=False, server_default=sa.text("'{}'::json")),
        sa.ForeignKeyConstraint(
            ["review_item_id"],
            ["content_review_items.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "review_item_id",
            "signal_key",
            name="uq_content_review_signal_item_key",
        ),
    )
    op.create_index(
        "idx_content_review_signal_user_item",
        "content_review_signals",
        ["user_id", "review_item_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_review_signal_user_type_marked",
        "content_review_signals",
        ["user_id", "signal_type", "last_marked_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_content_review_signals_user_id"),
        "content_review_signals",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "content_review_sessions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("review_item_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("review_type", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
        sa.Column(
            "started_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("ended_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("signal_count", sa.Integer(), nullable=True),
        sa.Column("result_stage", sa.Integer(), nullable=True),
        sa.Column("result_next_due_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("result_summary", sa.JSON(), nullable=True),
        sa.ForeignKeyConstraint(
            ["review_item_id"],
            ["content_review_items.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_content_review_sessions_user_status_started",
        "content_review_sessions",
        ["user_id", "status", "started_at"],
        unique=False,
    )
    op.create_index(
        "idx_content_review_sessions_item_started",
        "content_review_sessions",
        ["review_item_id", "started_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_content_review_sessions_user_id"),
        "content_review_sessions",
        ["user_id"],
        unique=False,
    )
    op.execute(
        "CREATE UNIQUE INDEX uq_content_review_active_session "
        "ON content_review_sessions (review_item_id, user_id) WHERE status = 'active'"
    )


def downgrade() -> None:
    op.drop_index("uq_content_review_active_session", table_name="content_review_sessions")
    op.drop_index(
        op.f("ix_content_review_sessions_user_id"),
        table_name="content_review_sessions",
    )
    op.drop_index(
        "idx_content_review_sessions_item_started",
        table_name="content_review_sessions",
    )
    op.drop_index(
        "idx_content_review_sessions_user_status_started",
        table_name="content_review_sessions",
    )
    op.drop_table("content_review_sessions")

    op.drop_index(
        op.f("ix_content_review_signals_user_id"),
        table_name="content_review_signals",
    )
    op.drop_index(
        "idx_content_review_signal_user_type_marked",
        table_name="content_review_signals",
    )
    op.drop_index(
        "idx_content_review_signal_user_item",
        table_name="content_review_signals",
    )
    op.drop_table("content_review_signals")

    op.drop_index(
        op.f("ix_content_review_items_user_id"),
        table_name="content_review_items",
    )
    op.drop_index(
        "idx_content_review_user_status_updated",
        table_name="content_review_items",
    )
    op.drop_index(
        "idx_content_review_user_type_due",
        table_name="content_review_items",
    )
    op.drop_table("content_review_items")
