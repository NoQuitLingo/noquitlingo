"""Keep legacy book identities in the existing small stored catalog.

Revision ID: b26ca34ef678
Revises: f1a7c8e90b24
"""

from alembic import op

from app.db.source_item_catalog_v2 import (
    downgrade_source_item_catalog_v2,
    upgrade_source_item_catalog_v2,
)

revision = "b26ca34ef678"
down_revision = "f1a7c8e90b24"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_source_item_catalog_v2(op.get_bind())


def downgrade():
    downgrade_source_item_catalog_v2(op.get_bind())
