"""Record per-account library inclusion without changing content identities.

Revision ID: a4d7e0f2b536
Revises: f3c6d9e1a425
"""

from alembic import op
import sqlalchemy as sa

from app.db.library_entries_v1 import BACKFILL_LIBRARY_ENTRIES_V1

revision = "a4d7e0f2b536"
down_revision = "f3c6d9e1a425"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "library_entries",
        sa.Column("user_id", sa.Text(), primary_key=True),
        sa.Column(
            "source_item_id",
            sa.Integer(),
            sa.ForeignKey("source_items.id", ondelete="RESTRICT"),
            primary_key=True,
        ),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.CheckConstraint(
            "status IN ('active', 'removed')", name="ck_library_entries_status"
        ),
        sa.CheckConstraint(
            "(status = 'active' AND removed_at IS NULL) OR "
            "(status = 'removed' AND removed_at IS NOT NULL)",
            name="ck_library_entries_removal",
        ),
    )
    op.create_index(
        "idx_library_entries_user_status",
        "library_entries",
        ["user_id", "status", "updated_at"],
    )
    op.create_index(
        "idx_library_entries_item_status",
        "library_entries",
        ["source_item_id", "status"],
    )
    op.execute(sa.text(BACKFILL_LIBRARY_ENTRIES_V1))


def downgrade() -> None:
    # Old runtime cannot represent multiple owners/removal. This is structural
    # rollback only, not a data-preserving rollback after entries have changed.
    op.drop_table("library_entries")
