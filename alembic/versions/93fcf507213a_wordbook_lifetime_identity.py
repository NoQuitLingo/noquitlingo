"""Bind Wordbook commands to immutable entity lifetimes.

Revision ID: 93fcf507213a
Revises: 82ebe4f61029
"""

from alembic import op

from app.db.wordbook_lifetime_v1 import (
    downgrade_wordbook_lifetime_v1,
    upgrade_wordbook_lifetime_v1,
)

revision = "93fcf507213a"
down_revision = "82ebe4f61029"
branch_labels = None
depends_on = None


def upgrade():
    upgrade_wordbook_lifetime_v1(op.get_bind())


def downgrade():
    downgrade_wordbook_lifetime_v1(op.get_bind())
