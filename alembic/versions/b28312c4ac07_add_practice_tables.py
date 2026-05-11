"""add practice tables

Revision ID: b28312c4ac07
Revises: f7c3a9b2d1e0
Create Date: 2026-05-11 21:48:02.781843

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b28312c4ac07"
down_revision: Union[str, Sequence[str], None] = "f7c3a9b2d1e0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "practice_days",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("local_date", sa.Date(), nullable=False),
        sa.Column("timezone", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("daily_summary", sa.Text(), nullable=True),
        sa.Column("daily_memory_summary", sa.Text(), nullable=True),
        sa.Column("session_count", sa.Integer(), nullable=False),
        sa.Column("total_minutes", sa.Integer(), nullable=False),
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
            "status IN ('active', 'completed')",
            name="ck_practice_days_status",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "local_date",
            "timezone",
            name="uq_practice_days_user_date_timezone",
        ),
    )
    op.create_index(
        "idx_practice_days_user_date",
        "practice_days",
        ["user_id", "local_date"],
        unique=False,
    )
    op.create_index(
        op.f("ix_practice_days_user_id"),
        "practice_days",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "practice_sessions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("day_id", sa.Integer(), nullable=False),
        sa.Column("origin", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("ai_recommended_goal", sa.Text(), nullable=True),
        sa.Column("difficulty", sa.Text(), nullable=True),
        sa.Column("context_snapshot", sa.JSON(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("suggested_review_points", sa.JSON(), nullable=False),
        sa.Column("user_feedback", sa.JSON(), nullable=False),
        sa.Column(
            "started_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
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
        sa.CheckConstraint(
            "status IN ('active', 'completed', 'abandoned')",
            name="ck_practice_sessions_status",
        ),
        sa.ForeignKeyConstraint(
            ["day_id"],
            ["practice_days.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_practice_sessions_day_started",
        "practice_sessions",
        ["day_id", "started_at"],
        unique=False,
    )
    op.create_index(
        "idx_practice_sessions_user_started",
        "practice_sessions",
        ["user_id", "started_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_practice_sessions_day_id"),
        "practice_sessions",
        ["day_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_practice_sessions_user_id"),
        "practice_sessions",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "practice_steps",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("session_id", sa.Integer(), nullable=False),
        sa.Column("step_order", sa.Integer(), nullable=False),
        sa.Column("step_type", sa.Text(), nullable=False),
        sa.Column("prompt", sa.Text(), nullable=True),
        sa.Column("user_input", sa.Text(), nullable=True),
        sa.Column("ai_response", sa.JSON(), nullable=False),
        sa.Column("feedback_mode", sa.Text(), nullable=True),
        sa.Column("metadata_json", sa.JSON(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["session_id"],
            ["practice_sessions.id"],
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "session_id",
            "step_order",
            name="uq_practice_steps_session_order",
        ),
    )
    op.create_index(
        "idx_practice_steps_session_order",
        "practice_steps",
        ["session_id", "step_order"],
        unique=False,
    )
    op.create_index(
        "idx_practice_steps_user_created",
        "practice_steps",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        op.f("ix_practice_steps_session_id"),
        "practice_steps",
        ["session_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_practice_steps_user_id"),
        "practice_steps",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "practice_memories",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("evidence_session_ids", sa.JSON(), nullable=False),
        sa.Column("confidence", sa.Float(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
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
            "status IN ('active', 'archived')",
            name="ck_practice_memories_status",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_practice_memories_user_kind",
        "practice_memories",
        ["user_id", "kind"],
        unique=False,
    )
    op.create_index(
        "idx_practice_memories_user_status",
        "practice_memories",
        ["user_id", "status"],
        unique=False,
    )
    op.create_index(
        op.f("ix_practice_memories_user_id"),
        "practice_memories",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "practice_settings",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("feedback_language", sa.Text(), nullable=False),
        sa.Column("difficulty_preference", sa.Text(), nullable=False),
        sa.Column("reflection_prompt_enabled", sa.Boolean(), nullable=False),
        sa.Column("skeleton_hints_enabled", sa.Boolean(), nullable=False),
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
            "difficulty_preference IN ('auto', 'easy', 'core', 'stretch')",
            name="ck_practice_settings_difficulty",
        ),
        sa.CheckConstraint(
            "feedback_language IN ('zh', 'en', 'mixed')",
            name="ck_practice_settings_feedback_language",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", name="uq_practice_settings_user"),
    )
    op.create_index(
        op.f("ix_practice_settings_user_id"),
        "practice_settings",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f("ix_practice_settings_user_id"), table_name="practice_settings")
    op.drop_table("practice_settings")

    op.drop_index(op.f("ix_practice_memories_user_id"), table_name="practice_memories")
    op.drop_index("idx_practice_memories_user_status", table_name="practice_memories")
    op.drop_index("idx_practice_memories_user_kind", table_name="practice_memories")
    op.drop_table("practice_memories")

    op.drop_index(op.f("ix_practice_steps_user_id"), table_name="practice_steps")
    op.drop_index(op.f("ix_practice_steps_session_id"), table_name="practice_steps")
    op.drop_index("idx_practice_steps_user_created", table_name="practice_steps")
    op.drop_index("idx_practice_steps_session_order", table_name="practice_steps")
    op.drop_table("practice_steps")

    op.drop_index(op.f("ix_practice_sessions_user_id"), table_name="practice_sessions")
    op.drop_index(op.f("ix_practice_sessions_day_id"), table_name="practice_sessions")
    op.drop_index("idx_practice_sessions_user_started", table_name="practice_sessions")
    op.drop_index("idx_practice_sessions_day_started", table_name="practice_sessions")
    op.drop_table("practice_sessions")

    op.drop_index(op.f("ix_practice_days_user_id"), table_name="practice_days")
    op.drop_index("idx_practice_days_user_date", table_name="practice_days")
    op.drop_table("practice_days")
