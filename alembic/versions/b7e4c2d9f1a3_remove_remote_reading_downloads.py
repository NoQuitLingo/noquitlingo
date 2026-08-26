"""Remove pre-launch remote Reading and legacy download records.

Revision ID: b7e4c2d9f1a3
Revises: a6d9e3f1b742
Create Date: 2026-08-09 00:00:00.000000

The deleted pre-launch data is intentionally not restorable. Downgrade recreates
an empty compatibility table only.
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "b7e4c2d9f1a3"
down_revision: Union[str, Sequence[str], None] = "a6d9e3f1b742"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_REMOTE_READING_SOURCE_IDS = """
    SELECT id
    FROM content_sources
    WHERE source_type = 'reading'
      AND source_id <> 'builtin:reading:local'
"""

_REMOTE_READING_SOURCE_NAMES = """
    SELECT source_id
    FROM content_sources
    WHERE source_type = 'reading'
      AND source_id <> 'builtin:reading:local'
"""


def upgrade() -> None:
    # The table belongs exclusively to the retired source-download subsystem.
    op.drop_table("download_records")

    op.execute(
        sa.text(
            f"""
            DELETE FROM source_item_units
            WHERE source_item_id IN (
                SELECT id FROM source_items
                WHERE source_db_id IN ({_REMOTE_READING_SOURCE_IDS})
            )
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            DELETE FROM user_library_collections
            WHERE source_db_id IN ({_REMOTE_READING_SOURCE_IDS})
               OR source_id IN ({_REMOTE_READING_SOURCE_NAMES})
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            DELETE FROM library_collection_intents
            WHERE source_db_id IN ({_REMOTE_READING_SOURCE_IDS})
               OR source_id IN ({_REMOTE_READING_SOURCE_NAMES})
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            DELETE FROM library_collection_generation_states
            WHERE source_id IN ({_REMOTE_READING_SOURCE_NAMES})
            """
        )
    )
    op.execute(
        sa.text(
            f"""
            DELETE FROM source_items
            WHERE source_db_id IN ({_REMOTE_READING_SOURCE_IDS})
            """
        )
    )
    op.execute(
        sa.text(
            """
            DELETE FROM content_sources
            WHERE source_type = 'reading'
              AND source_id <> 'builtin:reading:local'
            """
        )
    )


def downgrade() -> None:
    # Pre-launch records and remote Reading source graphs are not reconstructed.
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
        sa.Column("last_verified_at", sa.TIMESTAMP(timezone=True), nullable=True),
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
