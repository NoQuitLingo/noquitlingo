"""Make Library Entries the only imported-content ownership persistence.

Revision ID: c6f9a2b4d758
Revises: b5e8f1a3c647

Revision a4d7e0f2b536 has already copied explicit owners and upload claims without
changing source/unit/history identities. No account is selected in this step.
"""

from alembic import op
import sqlalchemy as sa

revision = "c6f9a2b4d758"
down_revision = "b5e8f1a3c647"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_index("idx_source_items_owner_source", table_name="source_items")
    op.drop_column("source_items", "owner_user_id")


def downgrade() -> None:
    # Multiple/removed Library Entries cannot be represented by one owner.
    # Preserve the entries; coordinated backup restore is required to roll back
    # membership semantics. Never guess one user or silently collapse grants.
    op.add_column("source_items", sa.Column("owner_user_id", sa.Text(), nullable=True))
    op.create_index(
        "idx_source_items_owner_source",
        "source_items",
        ["owner_user_id", "source_db_id"],
    )
