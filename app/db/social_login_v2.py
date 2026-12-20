"""Frozen, additive sign-in binding for PostgreSQL and local SQLite revision 48."""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

_TABLE = "social_login_attempts"


def _columns():
    return (
        sa.Column("surface", sa.String(6)),
        sa.Column("flow", sa.String(12)),
        sa.Column("client_id", sa.Text()),
        sa.Column("redirect_uri", sa.Text()),
    )


BINDING_COLUMNS = tuple(column.name for column in _columns())


def upgrade_social_login_v2(connection) -> None:
    # Fresh local databases already have these columns from create_all. Do not
    # guess a callback or client for an outstanding pre-upgrade transaction.
    existing = {column["name"] for column in sa.inspect(connection).get_columns(_TABLE)}
    op = Operations(MigrationContext.configure(connection))
    for column in _columns():
        if column.name not in existing:
            op.add_column(_TABLE, column)


def downgrade_social_login_v2(connection) -> None:
    # Never let an old worker redeem a bound handoff as a legacy web attempt.
    op = Operations(MigrationContext.configure(connection))
    connection.execute(
        sa.text("DELETE FROM social_login_attempts WHERE surface IS NOT NULL")
    )
    for column in reversed(BINDING_COLUMNS):
        op.drop_column(_TABLE, column)
