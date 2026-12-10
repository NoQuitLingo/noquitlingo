"""Exact local activity receipts and fenced performance snapshot pages.

Revision ID: 60c9d2e4f708
Revises: 4ea7b0c2f5d6
"""

from alembic import op
import sqlalchemy as sa
from app.db.local_activity_v1 import tables, upgrade_local_activity_v1

revision = "60c9d2e4f708"
down_revision = "4ea7b0c2f5d6"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_local_activity_v1(op.get_bind())


def downgrade():
    connection = op.get_bind()
    if connection.execute(
        sa.text("SELECT 1 FROM content_activity_receipts LIMIT 1")
    ).first():
        raise RuntimeError(
            "Activity receipts prevent replay duplicates; preserve populated receipts when rolling back"
        )
    for table in reversed(tables()):
        table.drop(connection)
