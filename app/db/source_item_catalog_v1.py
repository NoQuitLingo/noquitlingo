"""Frozen small catalog projection for Alembic and Local-Only schema upgrades."""

import sqlalchemy as sa
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.functions import FunctionElement

SOURCE_ITEM_CATALOG_KEYS_V1 = (
    "epub_filename",
    "filename",
    "local_book_id",
    "source_format",
    "indexed_epub_book_id",
    "index_status",
    "author",
    "lang",
    "cover",
    "storage_mode",
    "document_revision",
    "epub_parse_quality_status",
    "epub_parse_warning_count",
)
_COLUMN = "catalog_metadata_json"


class _CatalogMetadataV1(FunctionElement):
    type = sa.JSON()
    inherit_cache = True


@compiles(_CatalogMetadataV1, "postgresql")
def _postgres_catalog_metadata(element, compiler, **kwargs):
    detail = compiler.process(next(iter(element.clauses)), **kwargs)
    # json_build_object is STABLE, so cannot back a generated column. JSON/text
    # operators are IMMUTABLE and preserve JSON values, including bools/nulls.
    # This work runs on metadata writes, never on directory reads.
    parts = []
    for index, key in enumerate(SOURCE_ITEM_CATALOG_KEYS_V1):
        prefix = '{"' if index == 0 else ',"'
        parts.extend(
            (
                f"'{prefix}{key}\":'",
                f"coalesce(({detail} -> '{key}')::text, 'null')",
            )
        )
    parts.append("'}'")
    return "CAST((" + " || ".join(parts) + ") AS JSON)"


@compiles(_CatalogMetadataV1, "sqlite")
def _sqlite_catalog_metadata(element, compiler, **kwargs):
    detail = compiler.process(next(iter(element.clauses)), **kwargs)
    # -> retains the JSON subtype, so json_object embeds arrays/objects/bools
    # rather than quoting them or turning booleans into integers.
    pairs = ", ".join(
        f"'{key}', {detail} -> '{key}'" for key in SOURCE_ITEM_CATALOG_KEYS_V1
    )
    return f"json_object({pairs})"


def catalog_metadata_expression_v1():
    return _CatalogMetadataV1(sa.column("detail_json", sa.JSON()))


def upgrade_source_item_catalog_v1(connection):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    dialect = connection.dialect.name
    if dialect not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported catalog projection migration dialect")
    columns = {
        column["name"]: column
        for column in sa.inspect(connection).get_columns("source_items")
    }
    if _COLUMN in columns:
        if not (columns[_COLUMN].get("computed") or {}).get("persisted"):
            raise RuntimeError("Catalog projection must be STORED")
        return
    column = sa.Column(
        _COLUMN,
        sa.JSON(),
        sa.Computed(catalog_metadata_expression_v1(), persisted=True),
        nullable=False,
    )
    op = Operations(MigrationContext.configure(connection))
    if dialect == "postgresql":
        connection.exec_driver_sql("LOCK TABLE source_items IN ACCESS EXCLUSIVE MODE")
        op.add_column("source_items", column)
    else:
        if connection.exec_driver_sql("PRAGMA foreign_keys").scalar():
            raise RuntimeError("Catalog projection requires the SQLite schema owner")
        # Alembic otherwise tries to INSERT existing generated values into the
        # replacement table. Re-declare them in this batch so only writable
        # columns are copied and all projections are regenerated from detail.
        generated = [
            sa.Column(
                existing["name"],
                existing["type"],
                sa.Computed(
                    existing["computed"]["sqltext"],
                    persisted=existing["computed"]["persisted"],
                ),
                nullable=existing["nullable"],
            )
            for existing in columns.values()
            if existing.get("computed")
        ]
        with op.batch_alter_table("source_items", recreate="always") as batch:
            for existing in generated:
                batch.drop_column(existing.name)
                batch.add_column(existing)
            batch.add_column(column)


def downgrade_source_item_catalog_v1(connection):
    if connection.dialect.name not in {"postgresql", "sqlite"}:
        raise RuntimeError("Unsupported catalog projection migration dialect")
    connection.exec_driver_sql(f"ALTER TABLE source_items DROP COLUMN {_COLUMN}")
