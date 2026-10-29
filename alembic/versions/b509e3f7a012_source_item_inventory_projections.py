"""Stored SourceItem inventory projections for existing databases.

Revision ID: b509e3f7a012
Revises: a4f8d2c6e901
"""

from alembic import op

from app.db.source_item_metadata_v1 import (
    downgrade_source_item_metadata_v1,
    upgrade_source_item_metadata_v1,
)

revision = "b509e3f7a012"
down_revision = "a4f8d2c6e901"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_source_item_metadata_v1(op.get_bind())


def downgrade():
    downgrade_source_item_metadata_v1(op.get_bind())
