"""Add an explicit managed-object link without converting legacy avatars.

Revision ID: 3df6a9b1e4c5
Revises: 2ce5f8a0d3b4
"""

from alembic import op

from app.db.user_avatar_migration import (
    downgrade_user_avatar_v1,
    upgrade_user_avatar_v1,
)

revision = "3df6a9b1e4c5"
down_revision = "2ce5f8a0d3b4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_user_avatar_v1(op.get_bind())


def downgrade() -> None:
    downgrade_user_avatar_v1(op.get_bind())
