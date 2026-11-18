"""Add managed audiobook upload sessions.

Revision ID: c9d2e5f7a031
Revises: b8e1f4c6a920
Create Date: 2026-09-18
"""

from alembic import op
import sqlalchemy as sa

revision = "c9d2e5f7a031"
down_revision = "b8e1f4c6a920"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("content_upload_assets") as batch_op:
        batch_op.add_column(
            sa.Column(
                "content_kind",
                sa.String(length=16),
                server_default="reading",
                nullable=False,
            )
        )
        batch_op.create_check_constraint(
            "ck_content_upload_assets_content_kind",
            "content_kind IN ('reading', 'audiobook')",
        )
        batch_op.create_index(
            "idx_content_upload_assets_kind_status_updated",
            ["content_kind", "status", "updated_at"],
            unique=False,
        )

    op.create_table(
        "content_upload_sessions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("content_kind", sa.String(length=16), nullable=False),
        sa.Column("input_kind", sa.String(length=16), nullable=False),
        sa.Column("original_name", sa.String(length=260), nullable=False),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default="receiving",
            nullable=False,
        ),
        sa.Column("total_size_bytes", sa.BigInteger(), nullable=False),
        sa.Column(
            "received_size_bytes",
            sa.BigInteger(),
            server_default="0",
            nullable=False,
        ),
        sa.Column("file_count", sa.BigInteger(), nullable=False),
        sa.Column("claim_id", sa.String(length=36), nullable=True),
        sa.Column("error_code", sa.String(length=80), nullable=True),
        sa.Column(
            "error_retryable",
            sa.Boolean(),
            server_default=sa.false(),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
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
            "content_kind IN ('reading', 'audiobook')",
            name="ck_content_upload_sessions_content_kind",
        ),
        sa.CheckConstraint(
            "input_kind IN ('file', 'zip', 'folder')",
            name="ck_content_upload_sessions_input_kind",
        ),
        sa.CheckConstraint(
            "status IN ('receiving', 'finalizing', 'linked', 'failed', "
            "'canceled', 'expired')",
            name="ck_content_upload_sessions_status",
        ),
        sa.CheckConstraint(
            "total_size_bytes > 0",
            name="ck_content_upload_sessions_positive_total_size",
        ),
        sa.CheckConstraint(
            "received_size_bytes >= 0 AND received_size_bytes <= total_size_bytes",
            name="ck_content_upload_sessions_received_size",
        ),
        sa.CheckConstraint(
            "file_count > 0",
            name="ck_content_upload_sessions_positive_file_count",
        ),
        sa.ForeignKeyConstraint(
            ["claim_id"], ["content_upload_claims.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "idx_content_upload_sessions_user_status_updated",
        "content_upload_sessions",
        ["user_id", "status", "updated_at"],
        unique=False,
    )
    op.create_index(
        "idx_content_upload_sessions_status_expires",
        "content_upload_sessions",
        ["status", "expires_at"],
        unique=False,
    )

    op.create_table(
        "content_upload_session_files",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("session_id", sa.String(length=36), nullable=False),
        sa.Column("ordinal", sa.BigInteger(), nullable=False),
        sa.Column("relative_path", sa.String(length=1024), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column(
            "received_size_bytes",
            sa.BigInteger(),
            server_default="0",
            nullable=False,
        ),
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
            "ordinal >= 0",
            name="ck_content_upload_session_files_nonnegative_ordinal",
        ),
        sa.CheckConstraint(
            "size_bytes >= 0",
            name="ck_content_upload_session_files_nonnegative_size",
        ),
        sa.CheckConstraint(
            "received_size_bytes >= 0 AND received_size_bytes <= size_bytes",
            name="ck_content_upload_session_files_received_size",
        ),
        sa.ForeignKeyConstraint(
            ["session_id"], ["content_upload_sessions.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "session_id",
            "ordinal",
            name="uq_content_upload_session_files_session_ordinal",
        ),
        sa.UniqueConstraint(
            "session_id",
            "relative_path",
            name="uq_content_upload_session_files_session_path",
        ),
    )
    op.create_index(
        "idx_content_upload_session_files_session",
        "content_upload_session_files",
        ["session_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_table("content_upload_session_files")
    op.drop_table("content_upload_sessions")
    with op.batch_alter_table("content_upload_assets") as batch_op:
        batch_op.drop_index("idx_content_upload_assets_kind_status_updated")
        batch_op.drop_constraint("ck_content_upload_assets_content_kind", type_="check")
        batch_op.drop_column("content_kind")
