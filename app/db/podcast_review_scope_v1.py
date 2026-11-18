"""Additive scope identity; existing frozen selections remain global."""

from alembic.migration import MigrationContext
from alembic.operations import Operations
import sqlalchemy as sa


def upgrade_podcast_review_scope_v1(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    table = "podcast_review_sessions"
    columns = {item["name"] for item in sa.inspect(connection).get_columns(table)}
    if "scope_key" in columns:
        return
    op.add_column(
        table,
        sa.Column("scope_key", sa.Text(), nullable=False, server_default="global"),
    )
    op.drop_index("uq_podcast_review_active_session", table_name=table)
    op.create_index(
        "uq_podcast_review_active_session",
        table,
        ["user_id", "queue_kind", "scope_key"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )


def downgrade_podcast_review_scope_v1(connection) -> None:
    if connection.scalar(
        sa.text(
            "SELECT count(*) FROM podcast_review_sessions WHERE scope_key <> 'global'"
        )
    ):
        raise RuntimeError("Cannot discard retained episode Review sessions")
    op = Operations(MigrationContext.configure(connection))
    op.drop_index(
        "uq_podcast_review_active_session", table_name="podcast_review_sessions"
    )
    op.create_index(
        "uq_podcast_review_active_session",
        "podcast_review_sessions",
        ["user_id", "queue_kind"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )
    op.drop_column("podcast_review_sessions", "scope_key")
