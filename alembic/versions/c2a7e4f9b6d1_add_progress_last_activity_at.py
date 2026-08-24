"""Separate user progress activity from technical row updates.

Revision ID: c2a7e4f9b6d1
Revises: b6e4d2f9a1c3
Create Date: 2026-08-24 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c2a7e4f9b6d1"
down_revision: Union[str, Sequence[str], None] = "b6e4d2f9a1c3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _add_activity_column(table_name: str) -> None:
    op.add_column(
        table_name,
        sa.Column(
            "last_activity_at",
            sa.TIMESTAMP(timezone=True),
            nullable=True,
        ),
    )
    op.execute(
        sa.text(
            f"UPDATE {table_name} "
            "SET last_activity_at = updated_at "
            "WHERE last_activity_at IS NULL"
        )
    )
    op.alter_column(
        table_name,
        "last_activity_at",
        existing_type=sa.TIMESTAMP(timezone=True),
        nullable=False,
        server_default=sa.text("now()"),
    )


def upgrade() -> None:
    _add_activity_column("content_progress")
    _add_activity_column("content_progress_cursors")
    op.create_index(
        "idx_content_progress_user_activity",
        "content_progress",
        ["user_id", "last_activity_at"],
    )
    op.create_index(
        "idx_content_progress_cursor_user_activity",
        "content_progress_cursors",
        ["user_id", "last_activity_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "idx_content_progress_cursor_user_activity",
        table_name="content_progress_cursors",
    )
    op.drop_index(
        "idx_content_progress_user_activity",
        table_name="content_progress",
    )
    op.drop_column("content_progress_cursors", "last_activity_at")
    op.drop_column("content_progress", "last_activity_at")
