"""Add canonical content upload assets and uploader claims.

Revision ID: b8e1f4c6a920
Revises: a7c1d4e5b906
Create Date: 2026-09-17
"""

from alembic import op
import sqlalchemy as sa

revision = "b8e1f4c6a920"
down_revision = "a7c1d4e5b906"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "content_upload_assets",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("format", sa.String(length=32), nullable=False),
        sa.Column("media_type", sa.String(length=120), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default="queued",
            nullable=False,
        ),
        sa.Column("storage_rel_path", sa.Text(), nullable=True),
        sa.Column("public_title", sa.String(length=200), nullable=True),
        sa.Column("source_item_id", sa.Integer(), nullable=True),
        sa.Column("error_code", sa.String(length=80), nullable=True),
        sa.Column(
            "error_retryable",
            sa.Boolean(),
            server_default=sa.false(),
            nullable=False,
        ),
        sa.Column("processing_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('queued', 'validating', 'publishing', 'indexing', "
            "'ready', 'failed', 'removing', 'removed')",
            name="ck_content_upload_assets_status",
        ),
        sa.CheckConstraint(
            "length(sha256) = 64",
            name="ck_content_upload_assets_sha256_length",
        ),
        sa.CheckConstraint(
            "size_bytes > 0",
            name="ck_content_upload_assets_positive_size",
        ),
        sa.ForeignKeyConstraint(
            ["source_item_id"], ["source_items.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("sha256", name="uq_content_upload_assets_sha256"),
        sa.UniqueConstraint(
            "storage_rel_path", name="uq_content_upload_assets_storage_path"
        ),
    )
    op.create_index(
        "idx_content_upload_assets_source_item",
        "content_upload_assets",
        ["source_item_id"],
        unique=False,
    )
    op.create_index(
        "idx_content_upload_assets_status_updated",
        "content_upload_assets",
        ["status", "updated_at"],
        unique=False,
    )

    op.create_table(
        "content_upload_claims",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("asset_id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("original_filename", sa.String(length=260), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["asset_id"], ["content_upload_assets.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "asset_id",
            name="uq_content_upload_claims_user_asset",
        ),
    )
    op.create_index(
        "idx_content_upload_claims_user_created",
        "content_upload_claims",
        ["user_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_table("content_upload_claims")
    op.drop_table("content_upload_assets")
