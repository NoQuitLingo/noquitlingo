"""Stable local PDF annotation identities and soft-delete tombstones.

Revision ID: 82ebe4f61029
Revises: 71dad3e50918
"""

from alembic import op

from app.db.local_annotations_v1 import (
    downgrade_local_annotations_v1,
    upgrade_local_annotations_v1,
)

revision = "82ebe4f61029"
down_revision = "71dad3e50918"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_local_annotations_v1(op.get_bind())


def downgrade():
    downgrade_local_annotations_v1(op.get_bind())
