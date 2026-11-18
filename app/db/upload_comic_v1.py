"""Frozen explicit Comic upload-domain conversion shared by Alembic/Desktop."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa


_KIND_CHECKS = (
    ("content_upload_assets", "ck_content_upload_assets_content_kind"),
    ("content_upload_sessions", "ck_content_upload_sessions_content_kind"),
)
_PRIOR_KINDS = "content_kind IN ('reading', 'audiobook')"
_COMIC_KINDS = "content_kind IN ('reading', 'audiobook', 'comic')"


def _replace_kind_checks(connection, expression: str) -> None:
    sqlite = connection.dialect.name == "sqlite"
    if sqlite and connection.scalar(sa.text("PRAGMA foreign_keys")):
        # DROP TABLE with enforcement enabled would cascade into claims/files
        # and null linked sessions. Only the exclusive schema transaction may
        # disable enforcement before BEGIN and validate/restore it after DDL.
        raise RuntimeError(
            "Comic upload conversion requires the exclusive SQLite schema owner"
        )
    operations = Operations(MigrationContext.configure(connection))
    for table, constraint in _KIND_CHECKS:
        if sqlite:
            with operations.batch_alter_table(table) as batch:
                batch.drop_constraint(constraint, type_="check")
                batch.create_check_constraint(constraint, expression)
        else:
            operations.drop_constraint(constraint, table, type_="check")
            operations.create_check_constraint(constraint, table, expression)


def upgrade_upload_comic_v1(connection) -> None:
    _replace_kind_checks(connection, _COMIC_KINDS)
    # No existing upload/session is reclassified and no claim becomes inclusion
    # intent. Domain admission alone does not enable the Comic intake pipeline.


def downgrade_upload_comic_v1(connection) -> None:
    # Check both tables before *any* DDL: a receiving Comic session need not have
    # an asset yet, and a retained Comic asset need not have any live sessions.
    for table, _constraint in _KIND_CHECKS:
        if connection.scalar(
            sa.text(f"SELECT count(*) FROM {table} WHERE content_kind = 'comic'")
        ):
            raise RuntimeError(
                "Comic upload rows require coordinated backup recovery before downgrade"
            )
    _replace_kind_checks(connection, _PRIOR_KINDS)
