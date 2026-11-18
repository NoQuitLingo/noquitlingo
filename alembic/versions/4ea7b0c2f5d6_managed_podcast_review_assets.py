"""Allow managed Podcast review assets without converting legacy audio.

Revision ID: 4ea7b0c2f5d6
Revises: 3df6a9b1e4c5
"""

from alembic import op

from app.db.podcast_review_asset_migration import (
    downgrade_podcast_review_assets_v1,
    upgrade_podcast_review_assets_v1,
)

revision = "4ea7b0c2f5d6"
down_revision = "3df6a9b1e4c5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_podcast_review_assets_v1(op.get_bind())


def downgrade() -> None:
    downgrade_podcast_review_assets_v1(op.get_bind())
