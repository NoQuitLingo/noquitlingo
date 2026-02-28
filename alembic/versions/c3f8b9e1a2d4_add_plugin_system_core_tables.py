"""add_plugin_system_core_tables

Revision ID: c3f8b9e1a2d4
Revises: 7b2c1d4e9a11
Create Date: 2026-02-28 15:20:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c3f8b9e1a2d4"
down_revision: Union[str, Sequence[str], None] = "7b2c1d4e9a11"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "plugin_definitions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("plugin_key", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("api_version", sa.Text(), nullable=False, server_default="v1"),
        sa.Column("manifest_json", sa.JSON(), nullable=False),
        sa.Column(
            "is_official", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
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
        sa.UniqueConstraint("plugin_key"),
    )
    op.create_index(
        "idx_plugin_definitions_key", "plugin_definitions", ["plugin_key"], unique=True
    )

    op.create_table(
        "plugin_releases",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("plugin_definition_id", sa.Integer(), nullable=True),
        sa.Column("plugin_key", sa.Text(), nullable=False),
        sa.Column("version", sa.Text(), nullable=False),
        sa.Column(
            "distribution", sa.Text(), nullable=False, server_default="manifest-only"
        ),
        sa.Column("manifest_url", sa.Text(), nullable=True),
        sa.Column("package_url", sa.Text(), nullable=True),
        sa.Column("checksum_sha256", sa.Text(), nullable=True),
        sa.Column("signature", sa.Text(), nullable=True),
        sa.Column("published_at", sa.TIMESTAMP(), nullable=True),
        sa.Column(
            "is_revoked", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column("release_meta_json", sa.JSON(), nullable=False),
        sa.ForeignKeyConstraint(
            ["plugin_definition_id"], ["plugin_definitions.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "plugin_key", "version", name="uq_plugin_release_key_version"
        ),
    )
    op.create_index(
        "idx_plugin_releases_key_version",
        "plugin_releases",
        ["plugin_key", "version"],
        unique=False,
    )

    op.create_table(
        "source_instances",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("plugin_key", sa.Text(), nullable=False),
        sa.Column("plugin_version_pinned", sa.Text(), nullable=False),
        sa.Column("display_name", sa.Text(), nullable=False),
        sa.Column("config_encrypted", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default="draft"),
        sa.Column("health_json", sa.JSON(), nullable=False),
        sa.Column("sync_policy_json", sa.JSON(), nullable=False),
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
    )
    op.create_index(
        "ix_source_instances_user_id", "source_instances", ["user_id"], unique=False
    )
    op.create_index(
        "idx_source_instances_user_updated",
        "source_instances",
        ["user_id", "updated_at"],
        unique=False,
    )
    op.create_index(
        "idx_source_instances_user_status",
        "source_instances",
        ["user_id", "status"],
        unique=False,
    )

    op.create_table(
        "source_sync_states",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("source_instance_id", sa.String(length=36), nullable=False),
        sa.Column("last_sync_at", sa.TIMESTAMP(), nullable=True),
        sa.Column("last_success_at", sa.TIMESTAMP(), nullable=True),
        sa.Column("last_error_code", sa.Text(), nullable=True),
        sa.Column("last_error_message", sa.Text(), nullable=True),
        sa.Column("stats_json", sa.JSON(), nullable=False),
        sa.ForeignKeyConstraint(
            ["source_instance_id"], ["source_instances.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("source_instance_id", name="uq_source_sync_state_source"),
    )


def downgrade() -> None:
    op.drop_table("source_sync_states")
    op.drop_index("idx_source_instances_user_status", table_name="source_instances")
    op.drop_index("idx_source_instances_user_updated", table_name="source_instances")
    op.drop_index("ix_source_instances_user_id", table_name="source_instances")
    op.drop_table("source_instances")
    op.drop_index("idx_plugin_releases_key_version", table_name="plugin_releases")
    op.drop_table("plugin_releases")
    op.drop_index("idx_plugin_definitions_key", table_name="plugin_definitions")
    op.drop_table("plugin_definitions")
