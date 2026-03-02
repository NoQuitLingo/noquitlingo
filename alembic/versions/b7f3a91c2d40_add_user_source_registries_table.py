"""add_user_source_registries_table

Revision ID: b7f3a91c2d40
Revises: c3f8b9e1a2d4
Create Date: 2026-03-01 10:20:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b7f3a91c2d40"
down_revision: Union[str, Sequence[str], None] = "c3f8b9e1a2d4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_source_registries",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("registry_url", sa.Text(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "registry_url",
            name="uq_user_source_registry_user_url",
        ),
    )
    op.create_index(
        "ix_user_source_registries_user_id",
        "user_source_registries",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_user_source_registries_user_updated",
        "user_source_registries",
        ["user_id", "updated_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "idx_user_source_registries_user_updated",
        table_name="user_source_registries",
    )
    op.drop_index(
        "ix_user_source_registries_user_id", table_name="user_source_registries"
    )
    op.drop_table("user_source_registries")
