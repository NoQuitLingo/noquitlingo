"""Add portable usage accounting without changing existing content or accounts.

Revision ID: b60c4d8e9012
Revises: b509e3f7a012
"""

from alembic import op

from app.db.usage_v1 import downgrade_usage_v1, upgrade_usage_v1

revision = "b60c4d8e9012"
down_revision = "b509e3f7a012"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_usage_v1(op.get_bind())


def downgrade():
    downgrade_usage_v1(op.get_bind())
