"""allow YouTube content activity

Revision ID: a7c4e9d2f6b1
Revises: f6a1c9d4e2b7
Create Date: 2026-07-25 00:00:00.000000
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


revision: str = "a7c4e9d2f6b1"
down_revision: Union[str, Sequence[str], None] = "f6a1c9d4e2b7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_CONSTRAINT_NAME = "ck_content_activity_daily_mode"


def upgrade() -> None:
    op.drop_constraint(
        _CONSTRAINT_NAME,
        "content_activity_daily",
        type_="check",
    )
    op.create_check_constraint(
        _CONSTRAINT_NAME,
        "content_activity_daily",
        sa.text("mode IN ('reading', 'sentence_study', 'youtube')"),
    )


def downgrade() -> None:
    # This is a deliberate forward-compatible no-op. Historical YouTube rows
    # must survive cross-revision Self-host rollback, and the older application
    # remains compatible with a check constraint that accepts one extra mode.
    # A future narrowing requires a separate explicit data-retention migration.
    pass
