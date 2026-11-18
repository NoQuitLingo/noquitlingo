"""Frozen recent-capture Clip conversion shared by Alembic and Desktop SQLite."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa

_TABLE = "podcast_review_clips"
_CHECK = "ck_podcast_review_clips_origin"


def _require_schema_owner(connection) -> None:
    if connection.dialect.name == "sqlite" and connection.scalar(
        sa.text("PRAGMA foreign_keys")
    ):
        raise RuntimeError(
            "Recent Clip conversion requires the exclusive SQLite schema owner"
        )


def upgrade_recent_podcast_clips_v1(connection) -> None:
    _require_schema_owner(connection)
    inspector = sa.inspect(connection)
    columns = {column["name"]: column for column in inspector.get_columns(_TABLE)}
    checks = {
        constraint["name"] for constraint in inspector.get_check_constraints(_TABLE)
    }
    if "origin" in columns and columns["plan_id"]["nullable"] and _CHECK in checks:
        return
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table(_TABLE) as batch:
        if "origin" not in columns:
            batch.add_column(
                sa.Column("origin", sa.Text(), nullable=False, server_default="plan")
            )
        batch.alter_column("plan_id", existing_type=sa.Integer(), nullable=True)
        if _CHECK not in checks:
            batch.create_check_constraint(
                _CHECK,
                "(origin = 'plan' AND plan_id IS NOT NULL) OR "
                "(origin = 'recent_capture' AND plan_id IS NULL)",
            )


def downgrade_recent_podcast_clips_v1(connection) -> None:
    _require_schema_owner(connection)
    if connection.scalar(
        sa.text(
            "SELECT count(*) FROM podcast_review_clips WHERE origin = 'recent_capture'"
        )
    ):
        raise RuntimeError("Cannot downgrade while recent capture Clips exist")
    op = Operations(MigrationContext.configure(connection))
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_constraint(_CHECK, type_="check")
        batch.alter_column("plan_id", existing_type=sa.Integer(), nullable=False)
        batch.drop_column("origin")
