"""Add generated-image managed links without moving retained bytes.

Revision ID: 5fb8c1d3a6e7
Revises: 4ea7b0c2f5d6
"""

from alembic import op

from app.db.generated_image_storage_migration import (
    downgrade_generated_image_storage_v1,
    upgrade_generated_image_storage_v1,
)

revision = "5fb8c1d3a6e7"
down_revision = "4ea7b0c2f5d6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_generated_image_storage_v1(op.get_bind())


def downgrade() -> None:
    downgrade_generated_image_storage_v1(op.get_bind())
