"""Store small source-item catalog metadata outside the cold alias read path.

Revision ID: a15b923de567
Revises: f04a812cd456
"""

from alembic import op

from app.db.source_item_catalog_v1 import (
    downgrade_source_item_catalog_v1,
    upgrade_source_item_catalog_v1,
)

revision = "a15b923de567"
down_revision = "f04a812cd456"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_source_item_catalog_v1(op.get_bind())


def downgrade():
    downgrade_source_item_catalog_v1(op.get_bind())
