"""Move retained EPUB diagnostics out of library metadata.

Revision ID: f04a812cd456
Revises: e93f701bc345
"""

from alembic import op

from app.db.content_parse_reports_v1 import (
    downgrade_content_parse_reports_v1,
    upgrade_content_parse_reports_v1,
)

revision = "f04a812cd456"
down_revision = "e93f701bc345"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_content_parse_reports_v1(op.get_bind())


def downgrade():
    downgrade_content_parse_reports_v1(op.get_bind())
