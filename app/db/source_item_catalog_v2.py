"""Frozen identity extension of the existing stored catalog projection."""

import sqlalchemy as sa
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.functions import FunctionElement

from app.db.source_item_catalog_v1 import (
    SOURCE_ITEM_CATALOG_KEYS_V1,
    catalog_metadata_expression_v1,
)

_IDENTITY_KEYS = ("book_id", "indexed_pdf_item_id", "text_hash")
SOURCE_ITEM_CATALOG_KEYS_V2 = (*SOURCE_ITEM_CATALOG_KEYS_V1, *_IDENTITY_KEYS)
_COLUMN = "catalog_metadata_json"


class _CatalogMetadataV2(FunctionElement):
    type = sa.JSON()
    inherit_cache = True


@compiles(_CatalogMetadataV2, "postgresql")
def _postgres_catalog_metadata(element, compiler, **kwargs):
    detail = compiler.process(next(iter(element.clauses)), **kwargs)
    # Generated expressions must be immutable; preserve the original JSON types.
    parts = []
    for index, key in enumerate(SOURCE_ITEM_CATALOG_KEYS_V2):
        prefix = '{"' if index == 0 else ',"'
        parts.extend(
            (
                f"'{prefix}{key}\":'",
                f"coalesce(({detail} -> '{key}')::text, 'null')",
            )
        )
    parts.append("'}'")
    return "CAST((" + " || ".join(parts) + ") AS JSON)"


@compiles(_CatalogMetadataV2, "sqlite")
def _sqlite_catalog_metadata(element, compiler, **kwargs):
    detail = compiler.process(next(iter(element.clauses)), **kwargs)
    pairs = ", ".join(
        f"'{key}', {detail} -> '{key}'" for key in SOURCE_ITEM_CATALOG_KEYS_V2
    )
    return f"json_object({pairs})"


def catalog_metadata_expression_v2():
    return _CatalogMetadataV2(sa.column("detail_json", sa.JSON()))


def _replace_catalog(connection, *, identity_keys: bool):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    dialect = connection.dialect.name
    if dialect not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported catalog projection migration dialect")
    if dialect == "postgresql":
        connection.exec_driver_sql("LOCK TABLE source_items IN ACCESS EXCLUSIVE MODE")
    elif connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
        raise RuntimeError("Catalog projection requires the SQLite schema owner")
    columns = sa.inspect(connection).get_columns("source_items")
    catalog = next(column for column in columns if column["name"] == _COLUMN)
    computed = catalog.get("computed") or {}
    if not computed.get("persisted"):
        raise RuntimeError("Catalog projection must be STORED")
    has_identity_keys = all(f"'{key}'" in computed["sqltext"] for key in _IDENTITY_KEYS)
    if has_identity_keys == identity_keys:
        return
    expression = (
        catalog_metadata_expression_v2()
        if identity_keys
        else catalog_metadata_expression_v1()
    )
    replacement = sa.Column(
        _COLUMN, sa.JSON(), sa.Computed(expression, persisted=True), nullable=False
    )
    op = Operations(MigrationContext.configure(connection))
    if dialect == "postgresql":
        op.drop_column("source_items", _COLUMN)
        op.add_column("source_items", replacement)
    else:
        # All generated columns must be re-declared so Alembic copies only the
        # writable authority; the schema owner protects referencing child rows.
        with op.batch_alter_table("source_items", recreate="always") as batch:
            for column in columns:
                if not column.get("computed"):
                    continue
                batch.drop_column(column["name"])
                batch.add_column(
                    replacement
                    if column["name"] == _COLUMN
                    else sa.Column(
                        column["name"],
                        column["type"],
                        sa.Computed(
                            column["computed"]["sqltext"],
                            persisted=column["computed"]["persisted"],
                        ),
                        nullable=column["nullable"],
                    )
                )


def upgrade_source_item_catalog_v2(connection):
    _replace_catalog(connection, identity_keys=True)


def downgrade_source_item_catalog_v2(connection):
    _replace_catalog(connection, identity_keys=False)
