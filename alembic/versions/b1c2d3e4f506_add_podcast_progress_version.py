"""add podcast progress version

Revision ID: b1c2d3e4f506
Revises: a7d3e9f4b621
Create Date: 2026-06-05 12:00:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b1c2d3e4f506"
down_revision: Union[str, Sequence[str], None] = "a7d3e9f4b621"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "podcast_episode_progress",
        sa.Column(
            "progress_version",
            sa.Integer(),
            server_default="1",
            nullable=False,
        ),
    )


def downgrade() -> None:
    op.drop_column("podcast_episode_progress", "progress_version")
