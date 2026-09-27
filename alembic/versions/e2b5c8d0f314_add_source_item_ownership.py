"""Add preparatory source item ownership without changing admission or data.

Revision ID: e2b5c8d0f314
Revises: d1a4b7c9e203
Create Date: 2026-09-26
"""

from alembic import op
import sqlalchemy as sa

revision = "e2b5c8d0f314"
down_revision = "d1a4b7c9e203"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("source_items", sa.Column("owner_user_id", sa.Text(), nullable=True))
    op.create_index(
        "idx_source_items_owner_source",
        "source_items",
        ["owner_user_id", "source_db_id"],
    )


def downgrade() -> None:
    # Removes only preparatory ownership; no files/content/learning rows are deleted.
    op.drop_index("idx_source_items_owner_source", table_name="source_items")
    op.drop_column("source_items", "owner_user_id")
