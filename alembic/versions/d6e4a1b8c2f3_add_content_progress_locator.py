"""add content progress locator

Revision ID: d6e4a1b8c2f3
Revises: c9f1a2b3d4e5
Create Date: 2026-04-30 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "d6e4a1b8c2f3"
down_revision: Union[str, Sequence[str], None] = "c9f1a2b3d4e5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "content_progress_cursors",
        sa.Column("locator", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("content_progress_cursors", "locator")
