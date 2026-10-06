"""Exact receipts for typed local domain commands.

Revision ID: 71dad3e50918
Revises: 60c9d2e4f708
"""

from alembic import op
import sqlalchemy as sa
from app.db.local_commands_v1 import receipt_table, upgrade_local_commands_v1

revision = "71dad3e50918"
down_revision = "60c9d2e4f708"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_local_commands_v1(op.get_bind())


def downgrade():
    connection = op.get_bind()
    if connection.execute(
        sa.text("SELECT 1 FROM local_command_receipts LIMIT 1")
    ).first():
        raise RuntimeError(
            "Keep populated command receipts to prevent duplicate replay"
        )
    receipt_table().drop(connection)
