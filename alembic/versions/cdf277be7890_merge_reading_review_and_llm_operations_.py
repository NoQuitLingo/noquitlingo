"""merge reading review and llm operations heads

Revision ID: cdf277be7890
Revises: c752d9e3ba14, c862e9a3bd15
Create Date: 2026-11-15 19:35:00.888349

"""

from typing import Sequence, Union

# revision identifiers, used by Alembic.
revision: str = "cdf277be7890"
down_revision: Union[str, Sequence[str], None] = ("c752d9e3ba14", "c862e9a3bd15")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    pass


def downgrade() -> None:
    """Downgrade schema."""
    pass
