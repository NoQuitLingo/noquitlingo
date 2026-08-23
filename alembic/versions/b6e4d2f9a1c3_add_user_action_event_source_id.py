"""Add original source identity to user action events.

Revision ID: b6e4d2f9a1c3
Revises: 7a8fbc15fcab
Create Date: 2026-08-23 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b6e4d2f9a1c3"
down_revision: Union[str, Sequence[str], None] = "7a8fbc15fcab"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "user_action_events",
        sa.Column("source_id", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("user_action_events", "source_id")
