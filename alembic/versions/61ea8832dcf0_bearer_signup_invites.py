"""Replace recipient-bound signup invitations with expiring bearer codes.

Revision ID: 61ea8832dcf0
Revises: c4d09d36e8a1
"""

from alembic import op
import sqlalchemy as sa

revision = "61ea8832dcf0"
down_revision = "c4d09d36e8a1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # An invitation issued to a specific address must never become transferable.
    # This is a maintenance migration; older writers expect the recipient column.
    op.drop_table("signup_invites")
    op.create_table(
        "signup_invites",
        sa.Column("code_digest", sa.String(64), primary_key=True),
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
        raise RuntimeError("Revoke usable signup invitations before downgrading")
    op.drop_table("signup_invites")
    op.create_table(
        "signup_invites",
        sa.Column("email_digest", sa.String(64), primary_key=True),
        sa.Column("code_digest", sa.String(64), nullable=False, unique=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
