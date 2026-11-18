"""Frozen Podcast review asset schema prerequisite for Alembic and Desktop.

Assets remain owner-scoped logical identities, independently of retained Clips.
Legacy paths and learning state are untouched: no byte IO, inferred object links,
managed retention references, or asset/review pruning belongs in this conversion.
"""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa

_TABLE = "podcast_review_clip_assets"
_FOREIGN_KEY = "fk_podcast_review_clip_asset_object"
_CHECK = "ck_podcast_review_clip_asset_storage"


def _require_schema_owner(connection) -> None:
    if connection.dialect.name == "sqlite" and connection.scalar(
        sa.text("PRAGMA foreign_keys")
    ):
        # DROP TABLE with enforcement enabled would clear retained Clip links.
        # The exclusive owner disables FKs before BEGIN, validates before commit,
        # and restores enforcement before the connection returns to the pool.
        raise RuntimeError(
            "Podcast review asset conversion requires the exclusive SQLite schema owner"
        )


def upgrade_podcast_review_assets_v1(connection) -> None:
    _require_schema_owner(connection)
    inspector = sa.inspect(connection)
    columns = {column["name"]: column for column in inspector.get_columns(_TABLE)}
    foreign_keys = {
        constraint["name"] for constraint in inspector.get_foreign_keys(_TABLE)
    }
    checks = {
        constraint["name"] for constraint in inspector.get_check_constraints(_TABLE)
    }
    # Fresh Desktop baselines already have this shape. Historical replacements
    # use reflected existing tables and frozen DDL, never the evolving ORM.
    if (
        "managed_object_id" in columns
        and columns["relative_path"]["nullable"]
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
        if not columns["relative_path"]["nullable"]:
            batch.alter_column("relative_path", existing_type=sa.Text(), nullable=True)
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
                "(managed_object_id IS NOT NULL AND relative_path IS NULL) OR "
                "(managed_object_id IS NULL AND relative_path IS NOT NULL)",
            )


def downgrade_podcast_review_assets_v1(connection) -> None:
    _require_schema_owner(connection)
    # Refuse before DDL; never guess a former path or discard domain authority.
    if connection.scalar(
        sa.text(
            "SELECT count(*) FROM podcast_review_clip_assets "
            "WHERE managed_object_id IS NOT NULL"
        )
    ):
        raise RuntimeError(
            "Managed Podcast review asset links require coordinated backup recovery "
            "before downgrade"
        )
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_constraint(_FOREIGN_KEY, type_="foreignkey")
        batch.drop_constraint(_CHECK, type_="check")
        batch.drop_column("managed_object_id")
        batch.alter_column("relative_path", existing_type=sa.Text(), nullable=False)
