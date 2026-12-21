"""Bind existing English learning facts to language-scoped identities.

Revision ID: 7df106ad9c48
Revises: 2e8bc6a439d1

Run with writers stopped. This is not an online expansion.
"""

from alembic import op

from app.db.learning_language_v1 import (
    downgrade_empty_learning_language_v1,
    upgrade_learning_language_v1,
)

revision = "7df106ad9c48"
down_revision = "2e8bc6a439d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    upgrade_learning_language_v1(op.get_bind())


def downgrade() -> None:
    downgrade_empty_learning_language_v1(op.get_bind())
