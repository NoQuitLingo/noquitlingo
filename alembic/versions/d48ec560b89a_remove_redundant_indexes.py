"""Remove six automatically named duplicate indexes.

Revision ID: d48ec560b89a
Revises: c37db45fa789
"""

from alembic import op

from app.db.redundant_indexes_v1 import (
    downgrade_redundant_indexes_v1,
    upgrade_redundant_indexes_v1,
)

revision = "d48ec560b89a"
down_revision = "c37db45fa789"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_redundant_indexes_v1(op.get_bind())


def downgrade():
    downgrade_redundant_indexes_v1(op.get_bind())
