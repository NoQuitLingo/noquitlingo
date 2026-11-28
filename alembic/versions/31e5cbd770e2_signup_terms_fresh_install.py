"""Install signup Terms records for fresh server databases only.

Revision ID: 31e5cbd770e2
Revises: 9d8c228ab84f
"""

from alembic import op
import sqlalchemy as sa

revision = "31e5cbd770e2"
down_revision = "9d8c228ab84f"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    # Fail closed before DDL on an installation with accounts. There is no
    # adoption, backfill or existing-account upgrade in the pre-beta scope.
    connection.execute(
        sa.text("LOCK TABLE users, social_login_attempts IN ACCESS EXCLUSIVE MODE")
    )
    if connection.scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM users) OR EXISTS (SELECT 1 FROM social_login_attempts)"
        )
    ):
        raise RuntimeError(
            "Signup Terms schema is only supported for fresh installations"
        )
    op.add_column("users", sa.Column("terms_version", sa.String(32)))
    op.add_column("users", sa.Column("terms_accepted_at", sa.DateTime(timezone=True)))
    op.create_check_constraint(
        "ck_users_terms_acceptance_pair",
        "users",
        "(terms_version IS NULL) = (terms_accepted_at IS NULL)",
    )
    op.add_column("social_login_attempts", sa.Column("terms_version", sa.String(32)))


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(
        sa.text("LOCK TABLE users, social_login_attempts IN ACCESS EXCLUSIVE MODE")
    )
    if connection.scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM users WHERE terms_version IS NOT NULL) OR EXISTS (SELECT 1 FROM social_login_attempts WHERE terms_version IS NOT NULL)"
        )
    ):
        raise RuntimeError("Downgrade would discard signup Terms records")
    op.drop_column("social_login_attempts", "terms_version")
    op.drop_constraint("ck_users_terms_acceptance_pair", "users", type_="check")
    op.drop_column("users", "terms_accepted_at")
    op.drop_column("users", "terms_version")
