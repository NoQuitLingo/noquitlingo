"""add practice session source id

Revision ID: c8a4f2d9e6b1
Revises: b28312c4ac07
Create Date: 2026-05-12 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c8a4f2d9e6b1"
down_revision: Union[str, Sequence[str], None] = "b28312c4ac07"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "practice_sessions",
        sa.Column("source_session_id", sa.Integer(), nullable=True),
    )
    op.create_index(
        "idx_practice_sessions_source_session",
        "practice_sessions",
        ["user_id", "source_session_id"],
        unique=False,
    )
    op.create_index(
        "uq_practice_active_continuation_source",
        "practice_sessions",
        ["user_id", "source_session_id"],
        unique=True,
        postgresql_where=sa.text(
            "origin = 'continuation' "
            "AND status = 'active' "
            "AND source_session_id IS NOT NULL"
        ),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(
        "uq_practice_active_continuation_source",
        table_name="practice_sessions",
        postgresql_where=sa.text(
            "origin = 'continuation' "
            "AND status = 'active' "
            "AND source_session_id IS NOT NULL"
        ),
    )
    op.drop_index(
        "idx_practice_sessions_source_session",
        table_name="practice_sessions",
    )
    op.drop_column("practice_sessions", "source_session_id")
