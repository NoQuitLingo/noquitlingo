"""Add one-use signup invitations.

Revision ID: c4d09d36e8a1
Revises: 31e5cbd770e2
"""

from alembic import op
import sqlalchemy as sa

revision = "c4d09d36e8a1"
down_revision = "31e5cbd770e2"
branch_labels = None
depends_on = None
online_expand = True


def upgrade() -> None:
    op.create_table(
        "signup_invites",
        sa.Column("email_digest", sa.String(64), primary_key=True),
        sa.Column("code_digest", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    connection = op.get_bind()
    connection.execute(sa.text("LOCK TABLE signup_invites IN ACCESS EXCLUSIVE MODE"))
    if connection.scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM signup_invites WHERE expires_at > CURRENT_TIMESTAMP)"
        )
    ):
        raise RuntimeError("Downgrade would discard usable signup invitations")
    op.drop_table("signup_invites")
