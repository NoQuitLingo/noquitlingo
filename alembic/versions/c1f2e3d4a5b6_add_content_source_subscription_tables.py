"""add_content_source_subscription_tables

Revision ID: c1f2e3d4a5b6
Revises: 7b2c1d4e9a11
Create Date: 2026-03-04 12:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c1f2e3d4a5b6"
down_revision: Union[str, Sequence[str], None] = "7b2c1d4e9a11"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "content_sources",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("source_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("cover_url", sa.Text(), nullable=True),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("detail_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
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
        sa.UniqueConstraint("source_id", name="uq_content_sources_source_id"),
    )

    op.create_table(
        "user_source_subscriptions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_db_id", sa.Integer(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
        sa.Column("pinned", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("last_opened_at", sa.TIMESTAMP(), nullable=True),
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
        sa.ForeignKeyConstraint(["source_db_id"], ["content_sources.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "source_db_id",
            name="uq_user_source_subscriptions_user_source",
        ),
    )
    op.create_index(
        "idx_user_source_subscriptions_user_status",
        "user_source_subscriptions",
        ["user_id", "status"],
    )
    op.create_index(
        op.f("ix_user_source_subscriptions_user_id"),
        "user_source_subscriptions",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "source_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("source_db_id", sa.Integer(), nullable=False),
        sa.Column("item_id", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("cover_url", sa.Text(), nullable=True),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("item_type", sa.Text(), nullable=False, server_default="unknown"),
        sa.Column("size_bytes", sa.BigInteger(), nullable=True),
        sa.Column("checksum", sa.Text(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False, server_default="active"),
        sa.Column("capabilities_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("detail_json", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column(
            "source_format",
            sa.Text(),
            sa.Computed(
                sa.column("detail_json", sa.JSON)["source_format"].as_string(),
                persisted=True,
            ),
            nullable=True,
        ),
        sa.Column(
            "index_status",
            sa.Text(),
            sa.Computed(
                sa.column("detail_json", sa.JSON)["index_status"].as_string(),
                persisted=True,
            ),
            nullable=True,
        ),
        sa.Column(
            "local_book_id",
            sa.Text(),
            sa.Computed(
                sa.column("detail_json", sa.JSON)["local_book_id"].as_string(),
                persisted=True,
            ),
            nullable=True,
        ),
        sa.Column(
            "plain_text_owner_user_id",
            sa.Text(),
            sa.Computed(
                sa.column("detail_json", sa.JSON)["owner_user_id"].as_string(),
                persisted=True,
            ),
            nullable=True,
        ),
        sa.Column(
            "library_folder_key",
            sa.Text(),
            sa.Computed(
                sa.column("detail_json", sa.JSON)["library_folder_key"].as_string(),
                persisted=True,
            ),
            nullable=True,
        ),
        sa.Column("resources_json", sa.JSON(), nullable=False, server_default="{}"),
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
        sa.ForeignKeyConstraint(["source_db_id"], ["content_sources.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "source_db_id", "item_id", name="uq_source_items_scope_item"
        ),
    )
    op.create_index(
        "idx_source_items_source_status",
        "source_items",
        ["source_db_id", "status"],
    )

    op.create_table(
        "download_records",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_db_id", sa.Integer(), nullable=False),
        sa.Column("item_db_id", sa.Integer(), nullable=False),
        sa.Column("mode", sa.Text(), nullable=True),
        sa.Column("storage_backend", sa.Text(), nullable=False),
        sa.Column("local_path", sa.Text(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False, server_default="queued"),
        sa.Column(
            "progress_bytes", sa.BigInteger(), nullable=False, server_default="0"
        ),
        sa.Column("total_bytes", sa.BigInteger(), nullable=True),
        sa.Column("etag", sa.Text(), nullable=True),
        sa.Column("checksum", sa.Text(), nullable=True),
        sa.Column("last_verified_at", sa.TIMESTAMP(), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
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
        sa.ForeignKeyConstraint(["source_db_id"], ["content_sources.id"]),
        sa.ForeignKeyConstraint(["item_db_id"], ["source_items.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "item_db_id",
            "storage_backend",
            "mode",
            name="uq_download_records_scope",
        ),
    )
    op.create_index(
        "idx_download_records_user_status",
        "download_records",
        ["user_id", "status"],
    )
    op.create_index(
        op.f("ix_download_records_user_id"),
        "download_records",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_download_records_user_id"), table_name="download_records")
    op.drop_index("idx_download_records_user_status", table_name="download_records")
    op.drop_table("download_records")

    op.drop_index("idx_source_items_source_status", table_name="source_items")
    op.drop_table("source_items")

    op.drop_index(
        op.f("ix_user_source_subscriptions_user_id"),
        table_name="user_source_subscriptions",
    )
    op.drop_index(
        "idx_user_source_subscriptions_user_status",
        table_name="user_source_subscriptions",
    )
    op.drop_table("user_source_subscriptions")

    op.drop_table("content_sources")
