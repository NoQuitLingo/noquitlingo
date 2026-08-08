"""Add Podcasting 2.0 chapter source URLs.

Revision ID: f2a7c9d1e4b6
Revises: dc1ff4b63625
Create Date: 2026-07-24 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f2a7c9d1e4b6"
down_revision: Union[str, Sequence[str], None] = "dc1ff4b63625"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "podcast_episodes",
        sa.Column("chapters_source_url", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("podcast_episodes", "chapters_source_url")
