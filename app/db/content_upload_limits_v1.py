"""Additive intake markers shared by Alembic and Desktop SQLite revision 50."""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

UPLOAD_COLUMNS = {
    "content_upload_claims": {
        "quota_pending_month": sa.Integer,
        "quota_used_month": sa.Integer,
    },
    "content_upload_sessions": {
        "quota_month": sa.Integer,
        "quota_max_bytes": sa.BigInteger,
    },
}


def upgrade_upload_limits(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    for table, columns in UPLOAD_COLUMNS.items():
        # Fresh desktop databases already have the latest ORM metadata. Historical
        # claims are not evidence of a successful import in the current month.
        existing = {
            column["name"] for column in sa.inspect(connection).get_columns(table)
        }
        for name, column_type in columns.items():
            if name not in existing:
                op.add_column(table, sa.Column(name, column_type(), nullable=True))


def downgrade_upload_limits(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    for table, columns in UPLOAD_COLUMNS.items():
        source = sa.table(table, *(sa.column(name) for name in columns))
        populated = sa.or_(*(column.is_not(None) for column in source.c))
        if connection.scalar(sa.select(sa.exists().where(populated))):
            raise RuntimeError("Cannot discard recorded upload limits or usage")
    for table, columns in UPLOAD_COLUMNS.items():
        for name in columns:
            op.drop_column(table, name)
