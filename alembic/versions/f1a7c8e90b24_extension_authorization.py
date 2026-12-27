"""Add first-party browser extension pairing and revocable sessions.

Revision ID: f1a7c8e90b24
Revises: a15b923de567
"""

from alembic import op

from app.db.extension_auth_v1 import (
    downgrade_extension_auth_v1,
    upgrade_extension_auth_v1,
)

revision = "f1a7c8e90b24"
down_revision = "a15b923de567"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_extension_auth_v1(op.get_bind())


def downgrade():
    downgrade_extension_auth_v1(op.get_bind())
