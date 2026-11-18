"""Frozen avatar-object schema prerequisite shared by Alembic and Desktop.

Legacy keys, account metadata and timestamps remain untouched. File conversion
and managed liveness acquisition belong to a later explicit domain operation;
this migration neither reads bytes nor infers an object from a key/reference.
"""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa

_FOREIGN_KEY = "fk_users_avatar_object"
_CHECK = "ck_users_avatar_object_requires_key"


def _require_schema_owner(connection) -> None:
    if connection.dialect.name == "sqlite" and connection.scalar(
        sa.text("PRAGMA foreign_keys")
    ):
        # Replacing users with FK enforcement enabled can cascade into children.
        # Only the exclusive schema owner may disable it before BEGIN, validate
        # references before commit, and restore enforcement before pool return.
        raise RuntimeError(
            "Avatar conversion requires the exclusive SQLite schema owner"
        )


def upgrade_user_avatar_v1(connection) -> None:
    _require_schema_owner(connection)
    inspector = sa.inspect(connection)
    columns = {column["name"] for column in inspector.get_columns("users")}
    foreign_keys = {
        constraint["name"] for constraint in inspector.get_foreign_keys("users")
    }
    checks = {
        constraint["name"] for constraint in inspector.get_check_constraints("users")
    }
    # A fresh Desktop baseline already has this schema. Existing stores receive
    # explicit frozen DDL, never a replacement derived from the current ORM.
    if (
        "avatar_object_id" in columns
        and _FOREIGN_KEY in foreign_keys
        and _CHECK in checks
    ):
        return
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table("users") as batch:
        if "avatar_object_id" not in columns:
            batch.add_column(
                sa.Column("avatar_object_id", sa.String(32), nullable=True)
            )
        if _FOREIGN_KEY not in foreign_keys:
            batch.create_foreign_key(
                _FOREIGN_KEY,
                "managed_objects",
                ["avatar_object_id"],
                ["id"],
                ondelete="RESTRICT",
            )
        if _CHECK not in checks:
            batch.create_check_constraint(
                _CHECK, "avatar_object_id IS NULL OR avatar_key IS NOT NULL"
            )


def downgrade_user_avatar_v1(connection) -> None:
    _require_schema_owner(connection)
    # Refuse before any DDL: dropping a populated link would lose domain
    # authority even if a same-key legacy file happened to remain on disk.
    if connection.scalar(
        sa.text("SELECT count(*) FROM users WHERE avatar_object_id IS NOT NULL")
    ):
        raise RuntimeError(
            "Managed avatar links require coordinated backup recovery before downgrade"
        )
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table("users") as batch:
        batch.drop_constraint(_FOREIGN_KEY, type_="foreignkey")
        batch.drop_constraint(_CHECK, type_="check")
        batch.drop_column("avatar_object_id")
