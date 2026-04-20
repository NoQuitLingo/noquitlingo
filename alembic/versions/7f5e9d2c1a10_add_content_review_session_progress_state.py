"""add_content_review_session_progress_state

Revision ID: 7f5e9d2c1a10
Revises: b4c8d1e2f7a9
Create Date: 2026-04-20 12:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "7f5e9d2c1a10"
down_revision: Union[str, Sequence[str], None] = "b4c8d1e2f7a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "content_review_sessions",
        sa.Column("progress_state", sa.JSON(), nullable=True),
    )
    op.add_column(
        "content_review_sessions",
        sa.Column("progress_updated_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("content_review_sessions", "progress_updated_at")
    op.drop_column("content_review_sessions", "progress_state")
