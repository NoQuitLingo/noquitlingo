"""Add bounded fleet outcome counters and producer coverage.

Revision ID: e93f701bc345
Revises: d82e6f0ab234
"""

from alembic import op
from app.db.operations_schema import downgrade_operations, upgrade_operations

revision = "e93f701bc345"
down_revision = "d82e6f0ab234"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_operations(op.get_bind())


def downgrade() -> None:
    downgrade_operations(op.get_bind())
