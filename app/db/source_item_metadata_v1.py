"""Frozen inventory projections shared by Alembic and Local-Only upgrades."""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

# Metadata stays the write authority; these stored projections avoid repeatedly
# decompressing large diagnostics JSON during inventory and admission reads.
SOURCE_ITEM_METADATA_KEYS = {
    "source_format": "source_format",
    "index_status": "index_status",
    "local_book_id": "local_book_id",
    "plain_text_owner_user_id": "owner_user_id",
    "library_folder_key": "library_folder_key",
}
_TABLE = "source_items"


def _operations(connection):
    if connection.dialect.name not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported inventory projection migration dialect")
    if connection.dialect.name == "postgresql":
        connection.execute(sa.text("LOCK TABLE source_items IN ACCESS EXCLUSIVE MODE"))
    return Operations(MigrationContext.configure(connection))


def _require_sqlite_schema_owner(connection):
    # SQLite cannot ADD a STORED column and must copy the referenced parent.
    # Local-Only disables FK enforcement before BEGIN and validates before commit.
    if connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
        raise RuntimeError("Inventory projections require the SQLite schema owner")


def upgrade_source_item_metadata_v1(connection) -> None:
    op = _operations(connection)
    columns = {
        column["name"]: column for column in sa.inspect(connection).get_columns(_TABLE)
    }
    missing = []
    for name, key in SOURCE_ITEM_METADATA_KEYS.items():
        if name in columns:
            computed = columns[name].get("computed") or {}
            if not computed.get("persisted"):
                raise RuntimeError(f"Inventory projection is not STORED: {name}")
        else:
            missing.append(
                sa.Column(
                    name,
                    sa.Text(),
                    sa.Computed(
                        sa.column("detail_json", sa.JSON)[key].as_string(),
                        persisted=True,
                    ),
                    nullable=True,
                )
            )
    # Fresh baselines and the reviewed earlier direct DDL already have the five
    # columns. Recording this revision must not rebuild those tables or rows.
    if not missing:
        return
    if len(missing) != len(SOURCE_ITEM_METADATA_KEYS):
        raise RuntimeError("Incomplete inventory projection schema")
    if connection.dialect.name == "sqlite":
        _require_sqlite_schema_owner(connection)
        with op.batch_alter_table(_TABLE, recreate="always") as batch:
            for column in missing:
                batch.add_column(column)
    else:
        for column in missing:
            op.add_column(_TABLE, column)


def downgrade_source_item_metadata_v1(connection) -> None:
    op = _operations(connection)
    if connection.dialect.name == "sqlite":
        _require_sqlite_schema_owner(connection)
        with op.batch_alter_table(_TABLE, recreate="always") as batch:
            for name in SOURCE_ITEM_METADATA_KEYS:
                batch.drop_column(name)
    else:
        for name in SOURCE_ITEM_METADATA_KEYS:
            op.drop_column(_TABLE, name)
