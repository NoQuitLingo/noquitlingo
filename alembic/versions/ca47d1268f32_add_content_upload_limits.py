"""Track per-account admission on content intake and private claims."""

from alembic import op

from app.db.content_upload_limits_v1 import (
    downgrade_upload_limits,
    upgrade_upload_limits,
)

revision = "ca47d1268f32"
down_revision = "39b46ab313ce"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_upload_limits(op.get_bind())


def downgrade() -> None:
    downgrade_upload_limits(op.get_bind())
