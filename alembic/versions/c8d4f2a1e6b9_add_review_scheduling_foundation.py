"""Add the shared Review scheduling foundation.

Revision ID: c8d4f2a1e6b9
Revises: b7e4c2d9f1a3
Create Date: 2026-08-10 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c8d4f2a1e6b9"
down_revision: Union[str, Sequence[str], None] = "b7e4c2d9f1a3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "review_schedules",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "status",
            sa.Text(),
            server_default=sa.text("'active'"),
            nullable=False,
        ),
        sa.Column("due_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("last_review_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("fsrs_state", sa.Text(), nullable=False),
        sa.Column("fsrs_step", sa.Integer(), nullable=True),
        sa.Column("fsrs_stability", sa.Float(), nullable=True),
        sa.Column("fsrs_difficulty", sa.Float(), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("CURRENT_TIMESTAMP"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "fsrs_state IN ('learning', 'review', 'relearning')",
            name="ck_review_schedules_fsrs_state",
        ),
        sa.CheckConstraint(
            "status IN ('active', 'paused')",
            name="ck_review_schedules_status",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_review_schedules_status_due",
        "review_schedules",
        ["status", "due_at"],
    )

    op.create_table(
        "review_transitions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("schedule_id", sa.Integer(), nullable=False),
        sa.Column("rating", sa.Text(), nullable=False),
        sa.Column("answered_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("rating_mapper_version", sa.Text(), nullable=False),
        sa.Column("scheduler_version", sa.Text(), nullable=False),
        sa.Column("corrected_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "rating IN ('Again', 'Hard', 'Good', 'Easy')",
            name="ck_review_transitions_rating",
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"],
            ["review_schedules.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_review_transitions_schedule_history",
        "review_transitions",
        ["schedule_id", "answered_at", "id"],
    )


def downgrade() -> None:
    op.drop_index(
        "idx_review_transitions_schedule_history",
        table_name="review_transitions",
    )
    op.drop_table("review_transitions")
    op.drop_index("idx_review_schedules_status_due", table_name="review_schedules")
    op.drop_table("review_schedules")
