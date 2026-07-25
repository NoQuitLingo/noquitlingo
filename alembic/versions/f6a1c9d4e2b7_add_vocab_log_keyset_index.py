"""add vocabulary log keyset index

Revision ID: f6a1c9d4e2b7
Revises: e3b7c1d9a5f2
Create Date: 2026-07-24 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op


revision: str = "f6a1c9d4e2b7"
down_revision: Union[str, Sequence[str], None] = "e3b7c1d9a5f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_NEW_INDEX = "idx_vocab_log_user_created_id"
_LEGACY_INDEX = "idx_vocab_log_user_created"


def upgrade() -> None:
    # Create the replacement first so the recency read path stays indexed
    # throughout the migration. The extra id column makes ordering deterministic
    # and supports keyset pagination without an incremental tie sort.
    op.create_index(
        _NEW_INDEX,
        "vocab_learning_logs",
        ["user_id", "created_at", "id"],
        unique=False,
    )
    op.drop_index(_LEGACY_INDEX, table_name="vocab_learning_logs")


def downgrade() -> None:
    op.create_index(
        _LEGACY_INDEX,
        "vocab_learning_logs",
        ["user_id", "created_at"],
        unique=False,
    )
    op.drop_index(_NEW_INDEX, table_name="vocab_learning_logs")
