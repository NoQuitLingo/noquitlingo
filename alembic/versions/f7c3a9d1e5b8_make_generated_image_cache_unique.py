"""Make the Generated Image cache key unique.

Revision ID: f7c3a9d1e5b8
Revises: e4b8c2d7f1a9
Create Date: 2026-08-13 12:00:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f7c3a9d1e5b8"
down_revision: Union[str, Sequence[str], None] = "e4b8c2d7f1a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Generated images are derived cache data. Prefer a non-empty image, then the
    # oldest creation instant and UUID, so rehearsals and production converge on
    # the same retained row before uniqueness is enforced.
    op.execute(
        sa.text(
            """
            WITH ranked AS (
                SELECT
                    id,
                    ROW_NUMBER() OVER (
                        PARTITION BY word, context_hash
                        ORDER BY
                            CASE
                                WHEN image_data IS NOT NULL
                                     AND length(image_data) > 0 THEN 0
                                ELSE 1
                            END,
                            CASE WHEN created_at IS NULL THEN 1 ELSE 0 END,
                            created_at ASC,
                            CAST(id AS TEXT) ASC
                    ) AS duplicate_rank
                FROM generated_images
            )
            DELETE FROM generated_images
            WHERE id IN (
                SELECT id
                FROM ranked
                WHERE duplicate_rank > 1
            )
            """
        )
    )
    op.drop_index("ix_generated_images_word_context", table_name="generated_images")
    op.create_index(
        "ux_generated_images_word_context",
        "generated_images",
        ["word", "context_hash"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ux_generated_images_word_context", table_name="generated_images")
    op.create_index(
        "ix_generated_images_word_context",
        "generated_images",
        ["word", "context_hash"],
        unique=False,
    )
