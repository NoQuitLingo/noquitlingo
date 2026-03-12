"""add_user_action_events_table

Revision ID: f2a7b3c1d9e8
Revises: c1f2e3d4a5b6
Create Date: 2026-03-09 17:35:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "f2a7b3c1d9e8"
down_revision: Union[str, Sequence[str], None] = "c1f2e3d4a5b6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_action_events",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("event_name", sa.Text(), nullable=False),
        sa.Column("module", sa.Text(), nullable=False),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=True),
        sa.Column("content_id", sa.Text(), nullable=True),
        sa.Column("session_id", sa.Text(), nullable=True),
        sa.Column("duration_ms", sa.Integer(), nullable=True),
        sa.Column("position_seconds", sa.Float(), nullable=True),
        sa.Column("count", sa.Integer(), nullable=True),
        sa.Column("success", sa.Boolean(), nullable=True),
        sa.Column("error_code", sa.Text(), nullable=True),
        sa.Column("event_version", sa.Integer(), nullable=False),
        sa.Column("client_event_id", sa.Text(), nullable=True),
        sa.Column("dedupe_key", sa.Text(), nullable=False),
        sa.Column("attributes", sa.JSON(), nullable=False),
        sa.Column("occurred_at", sa.TIMESTAMP(), nullable=False),
        sa.Column(
            "received_at",
            sa.TIMESTAMP(),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "dedupe_key",
            name="uq_user_action_events_user_dedupe",
        ),
    )
    op.create_index(
        "ix_user_action_events_user_id",
        "user_action_events",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_user_action_events_user_time",
        "user_action_events",
        ["user_id", "occurred_at"],
        unique=False,
    )
    op.create_index(
        "idx_user_action_events_user_module_time",
        "user_action_events",
        ["user_id", "module", "occurred_at"],
        unique=False,
    )
    op.create_index(
        "idx_user_action_events_name_time",
        "user_action_events",
        ["event_name", "occurred_at"],
        unique=False,
    )
    op.create_index(
        "idx_user_action_events_content_time",
        "user_action_events",
        ["content_id", "occurred_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "idx_user_action_events_content_time", table_name="user_action_events"
    )
    op.drop_index("idx_user_action_events_name_time", table_name="user_action_events")
    op.drop_index(
        "idx_user_action_events_user_module_time", table_name="user_action_events"
    )
    op.drop_index("idx_user_action_events_user_time", table_name="user_action_events")
    op.drop_index("ix_user_action_events_user_id", table_name="user_action_events")
    op.drop_table("user_action_events")
