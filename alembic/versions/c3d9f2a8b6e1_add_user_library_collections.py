"""add user library collections

Revision ID: c3d9f2a8b6e1
Revises: b6f4c2d8a903
Create Date: 2026-06-17 09:30:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c3d9f2a8b6e1"
down_revision: Union[str, None] = "b6f4c2d8a903"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "user_library_collections",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_db_id", sa.Integer(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("collection_key", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("match_rules_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("origin", sa.Text(), nullable=False, server_default="fallback"),
        sa.Column("fingerprint", sa.Text(), nullable=True),
        sa.Column(
            "pinned_home", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column("home_sort_order", sa.Integer(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
        sa.Column("customized_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.ForeignKeyConstraint(["source_db_id"], ["content_sources.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "source_id",
            "collection_key",
            name="uq_user_library_collections_key",
        ),
    )
    op.create_index(
        "idx_user_library_collections_source_status",
        "user_library_collections",
        ["user_id", "source_id", "status"],
        unique=False,
    )
    op.create_index(
        "idx_user_library_collections_home",
        "user_library_collections",
        ["user_id", "pinned_home", "home_sort_order"],
        unique=False,
    )

    op.create_table(
        "library_collection_generation_states",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("folder_fingerprint", sa.Text(), nullable=False),
        sa.Column("strategy", sa.Text(), nullable=False, server_default="fallback"),
        sa.Column("status", sa.Text(), nullable=False, server_default="fallback"),
        sa.Column("model", sa.Text(), nullable=True),
        sa.Column("groups_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            nullable=False,
            server_default=sa.text("CURRENT_TIMESTAMP"),
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "source_id",
            name="uq_library_collection_generation_source",
        ),
    )


def downgrade() -> None:
    op.drop_table("library_collection_generation_states")
    op.drop_index(
        "idx_user_library_collections_home", table_name="user_library_collections"
    )
    op.drop_index(
        "idx_user_library_collections_source_status",
        table_name="user_library_collections",
    )
    op.drop_table("user_library_collections")
