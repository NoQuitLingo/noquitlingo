"""add comic completion to content progress

Revision ID: f0c2b8e7a6d4
Revises: e4c0a9b7d6f2
Create Date: 2026-05-05 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "f0c2b8e7a6d4"
down_revision: Union[str, Sequence[str], None] = "e4c0a9b7d6f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "content_progress",
        sa.Column(
            "is_completed",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.add_column(
        "content_progress",
        sa.Column("completed_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("content_progress", "completed_at")
    op.drop_column("content_progress", "is_completed")
