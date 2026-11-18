"""Frozen additive signup retry schema, shared by Alembic and Local-Only."""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def _columns():
    return [
        sa.Column(
            "email_verification_send_attempts",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
        sa.Column(
            "email_verification_failures",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
        sa.Column(
            "email_verification_retry_at", sa.DateTime(timezone=True), nullable=True
        ),
    ]


SIGNUP_VERIFICATION_COLUMNS = tuple(column.name for column in _columns())


def upgrade_signup_verification_v2(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    existing = {c["name"] for c in sa.inspect(connection).get_columns("users")}
    for column in _columns():
        if column.name not in existing:
            op.add_column("users", column)
    metadata = sa.MetaData()
    table = sa.Table(
        "auth_retry_limits",
        metadata,
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("failures", sa.Integer(), server_default="0", nullable=False),
        sa.Column("retry_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("window_started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("window_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    sa.Index("ix_auth_retry_limits_updated_at", table.c.updated_at)
    metadata.create_all(connection, checkfirst=True)


def downgrade_signup_verification_v2(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    op.drop_table("auth_retry_limits")
    for column in reversed(_columns()):
        op.drop_column("users", column.name)
