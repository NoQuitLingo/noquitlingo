"""Bind an invitation digest to a short-lived browser sign-in attempt."""

from alembic import op
import sqlalchemy as sa

revision = "39b46ab313ce"
down_revision = "fb7372d7a737"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "social_login_attempts", sa.Column("invitation_digest", sa.String(64))
    )


def downgrade() -> None:
    op.drop_column("social_login_attempts", "invitation_digest")
