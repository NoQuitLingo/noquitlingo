"""Reset collocation cache keys.

Revision ID: e7b9c2d4a6f0
Revises: d2f8a9c6e4b3
Create Date: 2026-07-04 00:00:00.000000
"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "e7b9c2d4a6f0"
down_revision: Union[str, None] = "d2f8a9c6e4b3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Drop legacy prompt-versioned collocation cache rows."""
    op.execute("DELETE FROM sentence_collocation_cache")


def downgrade() -> None:
    """No-op: deleted cache rows cannot be restored."""
    pass
