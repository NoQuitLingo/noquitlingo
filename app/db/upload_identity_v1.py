"""Frozen upload identity/inclusion conversion shared by Alembic and Desktop."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa


_OLD = "uq_content_upload_assets_sha256"
_NEW = "uq_content_upload_assets_domain_fingerprint"


def _assert_rebuild_safe(connection) -> None:
    if connection.dialect.name == "sqlite" and connection.scalar(
        sa.text("PRAGMA foreign_keys")
    ):
        raise RuntimeError(
            "Upload identity conversion requires the exclusive SQLite schema owner"
        )


def upgrade_upload_identity_v1(connection) -> None:
    operations = Operations(MigrationContext.configure(connection))
    inspector = sa.inspect(connection)
    if not {"content_kind", "format", "sha256"}.issubset(
        c["name"] for c in inspector.get_columns("content_upload_assets")
    ):
        raise RuntimeError(
            "Upload identity conversion requires the complete prior schema"
        )
    constraints = {
        c["name"] for c in inspector.get_unique_constraints("content_upload_assets")
    }
    if _OLD in constraints or _NEW not in constraints:
        _assert_rebuild_safe(connection)
        with operations.batch_alter_table("content_upload_assets") as batch:
            if _OLD in constraints:
                batch.drop_constraint(_OLD, type_="unique")
            if _NEW not in constraints:
                batch.create_unique_constraint(
                    _NEW, ["content_kind", "format", "sha256"]
                )
    columns = {c["name"] for c in inspector.get_columns("content_upload_claims")}
    if "inclusion_pending" not in columns:
        operations.add_column(
            "content_upload_claims",
            sa.Column(
                "inclusion_pending",
                sa.Boolean(),
                nullable=False,
                server_default=sa.false(),
            ),
        )
    # Old claims are attribution, not new intake intentions. Existing Library
    # Entries came from the earlier explicit conversion and are not modified.


def downgrade_upload_identity_v1(connection) -> None:
    # A downgrade cannot represent distinct domain identities with one hash.
    # Fail before any DDL rather than delete or merge content and learning links.
    duplicate = connection.execute(
        sa.text(
            "SELECT sha256 FROM content_upload_assets GROUP BY sha256 HAVING count(*) > 1 LIMIT 1"
        )
    ).first()
    if duplicate:
        raise RuntimeError(
            "Upload identity downgrade requires coordinated backup recovery"
        )
    _assert_rebuild_safe(connection)
    operations = Operations(MigrationContext.configure(connection))
    with operations.batch_alter_table("content_upload_assets") as batch:
        batch.drop_constraint(_NEW, type_="unique")
        batch.create_unique_constraint(_OLD, ["sha256"])
    operations.drop_column("content_upload_claims", "inclusion_pending")
