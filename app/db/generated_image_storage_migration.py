"""Frozen generated-image storage schema; retained bytes are never rewritten.

The explicit byte-conversion owner must publish verified objects before replacing
inline bytes. This DDL neither calls providers nor infers links or discards cache
entries. Existing cache identities, metadata, indexes and timestamps survive.
"""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa

_TABLE = "generated_images"
_FOREIGN_KEY = "fk_generated_images_object"
_CHECK = "ck_generated_images_storage"


def _require_schema_owner(connection) -> None:
    if connection.dialect.name == "sqlite" and connection.scalar(
        sa.text("PRAGMA foreign_keys")
    ):
        raise RuntimeError(
            "Generated image conversion requires the exclusive SQLite schema owner"
        )


def upgrade_generated_image_storage_v1(connection) -> None:
    _require_schema_owner(connection)
    inspector = sa.inspect(connection)
    columns = {column["name"]: column for column in inspector.get_columns(_TABLE)}
    foreign_keys = {item["name"] for item in inspector.get_foreign_keys(_TABLE)}
    checks = {item["name"] for item in inspector.get_check_constraints(_TABLE)}
    if (
        "managed_object_id" in columns
        and columns["image_data"]["nullable"]
        and _FOREIGN_KEY in foreign_keys
        and _CHECK in checks
    ):
        return
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table(_TABLE) as batch:
        if "managed_object_id" not in columns:
            batch.add_column(
                sa.Column("managed_object_id", sa.String(32), nullable=True)
            )
        if not columns["image_data"]["nullable"]:
            batch.alter_column(
                "image_data", existing_type=sa.LargeBinary(), nullable=True
            )
        if _FOREIGN_KEY not in foreign_keys:
            batch.create_foreign_key(
                _FOREIGN_KEY,
                "managed_objects",
                ["managed_object_id"],
                ["id"],
                ondelete="RESTRICT",
            )
        if _CHECK not in checks:
            batch.create_check_constraint(
                _CHECK,
                "(managed_object_id IS NOT NULL AND image_data IS NULL) OR "
                "(managed_object_id IS NULL AND image_data IS NOT NULL)",
            )


def downgrade_generated_image_storage_v1(connection) -> None:
    _require_schema_owner(connection)
    if connection.scalar(
        sa.text(
            "SELECT count(*) FROM generated_images WHERE managed_object_id IS NOT NULL"
        )
    ):
        raise RuntimeError(
            "Managed generated images require coordinated backup recovery before downgrade"
        )
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_constraint(_FOREIGN_KEY, type_="foreignkey")
        batch.drop_constraint(_CHECK, type_="check")
        batch.drop_column("managed_object_id")
        batch.alter_column("image_data", existing_type=sa.LargeBinary(), nullable=False)
