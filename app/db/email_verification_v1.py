"""Frozen additive User challenge columns, shared by Alembic and Local-Only.

One challenge per User avoids a second account-ownership/deletion inventory.
Existing verification and learning/usage state are never changed by this migration.
"""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def _columns():
    return [
        sa.Column("email_verification_nonce", sa.String(32), nullable=True),
        sa.Column("email_verification_digest", sa.String(64), nullable=True),
        sa.Column(
            "email_verification_expires_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column(
            "email_verification_attempts",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
        sa.Column(
            "email_verification_last_sent_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column(
            "email_verification_window_started_at",
            sa.DateTime(timezone=True),
            nullable=True,
        ),
        sa.Column(
            "email_verification_send_count",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
    ]


EMAIL_VERIFICATION_COLUMNS = tuple(column.name for column in _columns())


def upgrade_email_verification_v1(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    existing = {c["name"] for c in sa.inspect(connection).get_columns("users")}
    for column in _columns():
        if column.name not in existing:
            op.add_column("users", column)


def downgrade_email_verification_v1(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    for column in reversed(_columns()):
        op.drop_column("users", column.name)
