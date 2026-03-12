"""add_content_progress_cursors_table

Revision ID: 7b2c1d4e9a11
Revises: 4b7a2f6e8c91
Create Date: 2026-02-28 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "7b2c1d4e9a11"
down_revision: Union[str, Sequence[str], None] = "4b7a2f6e8c91"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "content_progress_cursors",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("content_id", sa.Text(), nullable=False),
        sa.Column("track_index", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("position_seconds", sa.Float(), nullable=False, server_default="0"),
        sa.Column("duration_seconds", sa.Float(), nullable=False, server_default="0"),
        sa.Column(
            "is_finished", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column("last_mode", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "source_type",
            "content_id",
            name="uq_content_progress_scope",
        ),
    )
    op.create_index(
        "idx_content_progress_user_updated",
        "content_progress_cursors",
        ["user_id", "updated_at"],
    )
    op.create_index(
        op.f("ix_content_progress_cursors_user_id"),
        "content_progress_cursors",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        op.f("ix_content_progress_cursors_user_id"),
        table_name="content_progress_cursors",
    )
    op.drop_index(
        "idx_content_progress_user_updated", table_name="content_progress_cursors"
    )
    op.drop_table("content_progress_cursors")
