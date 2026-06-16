"""add unique podcast session token hash

Revision ID: b6f4c2d8a903
Revises: a8d6f3b9c2e1
Create Date: 2026-06-16 10:40:00.000000
"""

from typing import Sequence, Union

from alembic import op


revision: str = "b6f4c2d8a903"
down_revision: Union[str, None] = "a8d6f3b9c2e1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        "uq_pls_user_session_token_hash",
        "podcast_listening_sessions",
        ["user_id", "session_token_hash"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(
        "uq_pls_user_session_token_hash",
        "podcast_listening_sessions",
    )
