"""add vocabulary title snapshots

Revision ID: b5d8f1a2c3e4
Revises: a4f3c2d1e0b9
Create Date: 2026-07-10
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b5d8f1a2c3e4"
down_revision: Union[str, Sequence[str], None] = "a4f3c2d1e0b9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "vocab_learning_logs",
        sa.Column("source_title_snapshot", sa.Text(), nullable=True),
    )
    op.add_column(
        "vocab_learning_logs",
        sa.Column("chapter_title_snapshot", sa.Text(), nullable=True),
    )

    # Backfill rows that already use the canonical indexed unit source_id. This
    # is deliberately metadata-only: migrations must not open or parse EPUBs.
    op.execute(
        sa.text(
            """
            UPDATE vocab_learning_logs
            SET chapter_title_snapshot = (
                SELECT source_item_units.title
                FROM source_item_units
                WHERE source_item_units.source_id = vocab_learning_logs.source_id
                  AND source_item_units.source_type = vocab_learning_logs.source_type
                  AND source_item_units.status = 'active'
                LIMIT 1
            )
            WHERE chapter_title_snapshot IS NULL
              AND source_id IS NOT NULL
              AND EXISTS (
                  SELECT 1
                  FROM source_item_units
                  WHERE source_item_units.source_id = vocab_learning_logs.source_id
                    AND source_item_units.source_type = vocab_learning_logs.source_type
                    AND source_item_units.status = 'active'
              )
            """
        )
    )
    op.execute(
        sa.text(
            """
            UPDATE vocab_learning_logs
            SET source_title_snapshot = (
                SELECT source_items.title
                FROM source_item_units
                JOIN source_items
                  ON source_items.id = source_item_units.source_item_id
                WHERE source_item_units.source_id = vocab_learning_logs.source_id
                  AND source_item_units.source_type = vocab_learning_logs.source_type
                  AND source_item_units.status = 'active'
                LIMIT 1
            )
            WHERE source_title_snapshot IS NULL
              AND source_id IS NOT NULL
              AND EXISTS (
                  SELECT 1
                  FROM source_item_units
                  JOIN source_items
                    ON source_items.id = source_item_units.source_item_id
                  WHERE source_item_units.source_id = vocab_learning_logs.source_id
                    AND source_item_units.source_type = vocab_learning_logs.source_type
                    AND source_item_units.status = 'active'
              )
            """
        )
    )


def downgrade() -> None:
    op.drop_column("vocab_learning_logs", "chapter_title_snapshot")
    op.drop_column("vocab_learning_logs", "source_title_snapshot")
