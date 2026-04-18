"""add_unfamiliar_items_user_recency_indexes

Revision ID: 4a9f2d7c6b31
Revises: 1b6a8e4c2d11
Create Date: 2026-04-18 15:10:00.000000

"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "4a9f2d7c6b31"
down_revision: Union[str, Sequence[str], None] = "1b6a8e4c2d11"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        "idx_vocab_log_user_created",
        "vocab_learning_logs",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "idx_slr_user_updated",
        "sentence_learning_records",
        ["user_id", "updated_at"],
        unique=False,
    )
    op.create_index(
        "idx_review_user_created",
        "review_items",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "idx_proficiency_user",
        "word_proficiency",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("idx_proficiency_user", table_name="word_proficiency")
    op.drop_index("idx_review_user_created", table_name="review_items")
    op.drop_index("idx_slr_user_updated", table_name="sentence_learning_records")
    op.drop_index("idx_vocab_log_user_created", table_name="vocab_learning_logs")
