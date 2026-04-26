"""add_vocab_log_user_word_created_index

Revision ID: a3e9b6c2d4f8
Revises: 8d7c3f2a1b90
Create Date: 2026-04-26 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "a3e9b6c2d4f8"
down_revision: Union[str, Sequence[str], None] = "8d7c3f2a1b90"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE vocab_learning_logs
        SET word = lower(btrim(word))
        WHERE word IS NOT NULL
          AND word <> lower(btrim(word))
        """
    )
    op.execute(
        """
        UPDATE word_proficiency
        SET word = lower(btrim(word))
        WHERE word IS NOT NULL
          AND word <> lower(btrim(word))
        """
    )
    op.create_index(
        "idx_vocab_log_user_word_created",
        "vocab_learning_logs",
        ["user_id", "word", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "idx_vocab_log_user_word_created",
        table_name="vocab_learning_logs",
    )
