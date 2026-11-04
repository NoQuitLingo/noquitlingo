"""Frozen Wordbook lifetime conversion shared by Alembic and Local-Only."""

from uuid import UUID, uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

_TABLE = "user_wordbooks"
_INDEX = "uq_user_wordbooks_lifetime"


def upgrade_wordbook_lifetime_v1(connection) -> None:
    if connection.dialect.name == "postgresql":
        connection.execute(
            sa.text("LOCK TABLE user_wordbooks IN ACCESS EXCLUSIVE MODE")
        )
    op = Operations(MigrationContext.configure(connection))
    columns = {c["name"]: c for c in sa.inspect(connection).get_columns(_TABLE)}
    if "lifetime_id" not in columns:
        op.add_column(_TABLE, sa.Column("lifetime_id", sa.Text(), nullable=True))
    # Assign identities only to rows which currently exist. Do not infer identities
    # for historical receipts, client journals, deleted books, or imported IDs.
    rows = connection.execute(sa.text("SELECT id, lifetime_id FROM user_wordbooks"))
    for book_id, lifetime in rows:
        if lifetime is None:
            connection.execute(
                sa.text("UPDATE user_wordbooks SET lifetime_id=:lifetime WHERE id=:id"),
                {"id": book_id, "lifetime": str(uuid4())},
            )
        elif str(UUID(lifetime)) != lifetime:
            raise RuntimeError("Invalid existing Wordbook lifetime identity")
    nullable = columns.get("lifetime_id", {}).get("nullable", True)
    if nullable:
        if connection.dialect.name == "sqlite":
            # Rebuilding a parent table with enforcement on can cascade into its
            # entries. Local-Only supplies sqlite_schema_transaction before BEGIN.
            if connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
                raise RuntimeError(
                    "Wordbook conversion requires the SQLite schema owner"
                )
            with op.batch_alter_table(_TABLE) as batch:
                batch.alter_column(
                    "lifetime_id", existing_type=sa.Text(), nullable=False
                )
        else:
            op.alter_column(
                _TABLE, "lifetime_id", existing_type=sa.Text(), nullable=False
            )
    if _INDEX not in {i["name"] for i in sa.inspect(connection).get_indexes(_TABLE)}:
        op.create_index(_INDEX, _TABLE, ["lifetime_id"], unique=True)


def downgrade_wordbook_lifetime_v1(connection) -> None:
    # Pre-release empty-state rollback only. An empty server cannot prove that
    # released clients have no pending commands; reassess before shipping them.
    if connection.dialect.name == "postgresql":
        connection.execute(
            sa.text(
                "LOCK TABLE user_wordbooks, local_command_receipts "
                "IN ACCESS EXCLUSIVE MODE"
            )
        )
    if (
        connection.execute(sa.text("SELECT 1 FROM user_wordbooks LIMIT 1")).first()
        is not None
        or connection.execute(
            sa.text(
                "SELECT 1 FROM local_command_receipts WHERE domain='wordbooks' LIMIT 1"
            )
        ).first()
        is not None
    ):
        raise RuntimeError(
            "Restore a coordinated backup rather than remove Wordbook lifetime identities"
        )
    op = Operations(MigrationContext.configure(connection))
    op.drop_index(_INDEX, table_name=_TABLE)
    op.drop_column(_TABLE, "lifetime_id")
