"""Bind provider attempts to their initiating API surface, client and flow.

Revision ID: b905df371e68
Revises: 7df106ad9c48

Drain pre-binding workers before admitting native traffic. The schema is
additive, but old callback handlers do not enforce the surface boundary.
"""

from alembic import op

from app.db.social_login_v2 import downgrade_social_login_v2, upgrade_social_login_v2

revision = "b905df371e68"
down_revision = "7df106ad9c48"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_social_login_v2(op.get_bind())


def downgrade() -> None:
    downgrade_social_login_v2(op.get_bind())
