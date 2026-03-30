"""add_context_explain_created_at_index

Revision ID: 5f1e8b2c9d44
Revises: 4d9c1a2b7e55
Create Date: 2026-03-30 14:10:00.000000

"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "5f1e8b2c9d44"
down_revision: Union[str, Sequence[str], None] = "4d9c1a2b7e55"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index(
        "idx_context_explain_created_at",
        "context_explanation_cache",
        ["created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "idx_context_explain_created_at",
        table_name="context_explanation_cache",
    )
