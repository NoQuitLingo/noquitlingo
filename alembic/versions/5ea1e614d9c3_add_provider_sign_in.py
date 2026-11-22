"""Add Google and Apple sign-in state and identity tables."""

from alembic import op

from app.db.social_login_v1 import downgrade_social_login_v1, upgrade_social_login_v1

revision = "5ea1e614d9c3"
down_revision = "a6d47b1c0f29"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_social_login_v1(op.get_bind())


def downgrade() -> None:
    downgrade_social_login_v1(op.get_bind())
