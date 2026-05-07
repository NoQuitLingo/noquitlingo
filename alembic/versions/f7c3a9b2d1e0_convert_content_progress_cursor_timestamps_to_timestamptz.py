"""convert_content_progress_cursor_timestamps_to_timestamptz

Revision ID: f7c3a9b2d1e0
Revises: f0c2b8e7a6d4
Create Date: 2026-05-06 19:30:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "f7c3a9b2d1e0"
down_revision: Union[str, Sequence[str], None] = "f0c2b8e7a6d4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _alter_to_timestamptz(column: str) -> None:
    op.alter_column(
        "content_progress_cursors",
        column,
        type_=sa.TIMESTAMP(timezone=True),
        existing_type=sa.TIMESTAMP(),
        postgresql_using=f"timezone('UTC', {column})",
    )


def _alter_to_timestamp(column: str) -> None:
    op.alter_column(
        "content_progress_cursors",
        column,
        type_=sa.TIMESTAMP(),
        existing_type=sa.TIMESTAMP(timezone=True),
        postgresql_using=f"timezone('UTC', {column})",
    )


def upgrade() -> None:
    # These cursors were created under DB sessions pinned to UTC, so legacy naive
    # values already represent UTC instants.
    _alter_to_timestamptz("created_at")
    _alter_to_timestamptz("updated_at")


def downgrade() -> None:
    _alter_to_timestamp("updated_at")
    _alter_to_timestamp("created_at")
