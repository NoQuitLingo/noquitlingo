"""add_unclear_marks_to_study_basket_states

Revision ID: 7b8e6c4d2a10
Revises: f2a7b3c1d9e8
Create Date: 2026-03-22 15:10:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "7b8e6c4d2a10"
down_revision: Union[str, Sequence[str], None] = "f2a7b3c1d9e8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "study_basket_states",
        sa.Column(
            "unclear_marks",
            sa.JSON(),
            nullable=False,
            server_default=sa.text("'[]'"),
        ),
    )
    op.alter_column("study_basket_states", "unclear_marks", server_default=None)


def downgrade() -> None:
    op.drop_column("study_basket_states", "unclear_marks")
