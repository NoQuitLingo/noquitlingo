"""rename_plugin_tables_to_source_subscriptions

Revision ID: d1f4a9c7e2b3
Revises: b7f3a91c2d40
Create Date: 2026-03-02 14:58:00.000000

"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "d1f4a9c7e2b3"
down_revision: Union[str, Sequence[str], None] = "b7f3a91c2d40"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Tables
    op.rename_table("plugin_definitions", "source_definitions")
    op.rename_table("plugin_releases", "source_definition_releases")
    op.rename_table("source_instances", "source_subscriptions")
    op.rename_table("source_sync_states", "source_subscription_sync_states")

    # Columns
    op.alter_column(
        "source_definitions", "plugin_key", new_column_name="source_definition_id"
    )

    op.alter_column(
        "source_definition_releases",
        "plugin_definition_id",
        new_column_name="source_definition_ref_id",
    )
    op.alter_column(
        "source_definition_releases",
        "plugin_key",
        new_column_name="source_definition_id",
    )

    op.alter_column(
        "source_subscriptions", "plugin_key", new_column_name="source_definition_id"
    )
    op.alter_column(
        "source_subscriptions",
        "plugin_version_pinned",
        new_column_name="definition_version",
    )

    op.alter_column(
        "source_subscription_sync_states",
        "source_instance_id",
        new_column_name="subscription_id",
    )


def downgrade() -> None:
    # Columns rollback
    op.alter_column(
        "source_subscription_sync_states",
        "subscription_id",
        new_column_name="source_instance_id",
    )

    op.alter_column(
        "source_subscriptions",
        "definition_version",
        new_column_name="plugin_version_pinned",
    )
    op.alter_column(
        "source_subscriptions", "source_definition_id", new_column_name="plugin_key"
    )

    op.alter_column(
        "source_definition_releases",
        "source_definition_id",
        new_column_name="plugin_key",
    )
    op.alter_column(
        "source_definition_releases",
        "source_definition_ref_id",
        new_column_name="plugin_definition_id",
    )

    op.alter_column(
        "source_definitions", "source_definition_id", new_column_name="plugin_key"
    )

    # Tables rollback
    op.rename_table("source_subscription_sync_states", "source_sync_states")
    op.rename_table("source_subscriptions", "source_instances")
    op.rename_table("source_definition_releases", "plugin_releases")
    op.rename_table("source_definitions", "plugin_definitions")
