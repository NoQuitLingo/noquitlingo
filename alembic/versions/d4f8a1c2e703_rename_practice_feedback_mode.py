"""Rename practice feedback language to language-neutral feedback mode.

Revision ID: d4f8a1c2e703
Revises: a9c4e7f2b6d1
Create Date: 2026-09-02 12:00:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "d4f8a1c2e703"
down_revision: Union[str, Sequence[str], None] = "a9c4e7f2b6d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.drop_constraint(
            "ck_practice_settings_feedback_language",
            type_="check",
        )
        batch_op.alter_column(
            "feedback_language",
            new_column_name="feedback_mode",
            existing_type=sa.Text(),
            existing_nullable=False,
        )

    op.execute(
        """
        UPDATE practice_settings
        SET feedback_mode = CASE feedback_mode
            WHEN 'en' THEN 'target'
            WHEN 'zh' THEN 'explanation'
            WHEN 'mixed' THEN 'bilingual'
            ELSE 'bilingual'
        END
        """
    )

    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.create_check_constraint(
            "ck_practice_settings_feedback_mode",
            "feedback_mode IN ('target', 'explanation', 'bilingual')",
        )


def downgrade() -> None:
    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.drop_constraint(
            "ck_practice_settings_feedback_mode",
            type_="check",
        )

    op.execute(
        """
        UPDATE practice_settings
        SET feedback_mode = CASE feedback_mode
            WHEN 'target' THEN 'en'
            WHEN 'explanation' THEN 'zh'
            WHEN 'bilingual' THEN 'mixed'
            ELSE 'mixed'
        END
        """
    )

    with op.batch_alter_table("practice_settings") as batch_op:
        batch_op.alter_column(
            "feedback_mode",
            new_column_name="feedback_language",
            existing_type=sa.Text(),
            existing_nullable=False,
        )
        batch_op.create_check_constraint(
            "ck_practice_settings_feedback_language",
            "feedback_language IN ('zh', 'en', 'mixed')",
        )
