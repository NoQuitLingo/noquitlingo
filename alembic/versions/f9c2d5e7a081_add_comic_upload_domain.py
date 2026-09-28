"""Admit the explicit Comic destination without reclassifying existing uploads.

Revision ID: f9c2d5e7a081
Revises: e8b1c4d6f970
"""

from alembic import op

from app.db.upload_comic_v1 import (
    downgrade_upload_comic_v1,
    upgrade_upload_comic_v1,
)

revision = "f9c2d5e7a081"
down_revision = "e8b1c4d6f970"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_upload_comic_v1(op.get_bind())


def downgrade() -> None:
    downgrade_upload_comic_v1(op.get_bind())
