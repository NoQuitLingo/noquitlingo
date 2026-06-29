"""add reading word count stats

Revision ID: d2f8a9c6e4b3
Revises: f9a6c4d2e8b1
Create Date: 2026-06-29 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "d2f8a9c6e4b3"
down_revision: Union[str, Sequence[str], None] = "f9a6c4d2e8b1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "source_item_units",
        sa.Column("word_count", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "content_activity_daily",
        sa.Column("word_count_delta", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "content_progress",
        sa.Column("word_counted_anchor_index", sa.Integer(), nullable=True),
    )
    op.add_column(
        "content_progress",
        sa.Column("word_counted_total", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("content_progress", "word_counted_total")
    op.drop_column("content_progress", "word_counted_anchor_index")
    op.drop_column("content_activity_daily", "word_count_delta")
    op.drop_column("source_item_units", "word_count")
