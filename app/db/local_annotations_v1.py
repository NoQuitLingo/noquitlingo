"""Frozen additive PDF annotation schema shared by Alembic and Local-Only."""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.db.types import AppDateTime

_TABLE = "content_annotations"
_INDEX = "uq_content_annotations_user_client_id"


def upgrade_local_annotations_v1(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    inspector = sa.inspect(connection)
    columns = {column["name"] for column in inspector.get_columns(_TABLE)}
    if "client_id" not in columns:
        op.add_column(_TABLE, sa.Column("client_id", sa.String(36), nullable=True))
    if "deleted_at" not in columns:
        op.add_column(_TABLE, sa.Column("deleted_at", AppDateTime(), nullable=True))
    if _INDEX not in {index["name"] for index in inspector.get_indexes(_TABLE)}:
        op.create_index(_INDEX, _TABLE, ["user_id", "client_id"], unique=True)
    # Existing numeric IDs, geometry, timestamps and rows remain untouched.


def downgrade_local_annotations_v1(connection) -> None:
    if connection.dialect.name == "postgresql":
        connection.execute(
            sa.text("LOCK TABLE content_annotations IN ACCESS EXCLUSIVE MODE")
        )
    inspector = sa.inspect(connection)
    columns = {column["name"] for column in inspector.get_columns(_TABLE)}
    populated_conditions = [
        f"{name} IS NOT NULL" for name in ("client_id", "deleted_at") if name in columns
    ]
    if (
        populated_conditions
        and connection.execute(
            sa.text(
                "SELECT 1 FROM content_annotations WHERE "
                + " OR ".join(populated_conditions)
                + " LIMIT 1"
            )
        ).first()
        is not None
    ):
        raise RuntimeError(
            "Keep annotation client identities and tombstones to preserve replay semantics"
        )
    op = Operations(MigrationContext.configure(connection))
    if _INDEX in {index["name"] for index in inspector.get_indexes(_TABLE)}:
        op.drop_index(_INDEX, table_name=_TABLE)
    for name in ("deleted_at", "client_id"):
        if name in columns:
            op.drop_column(_TABLE, name)
