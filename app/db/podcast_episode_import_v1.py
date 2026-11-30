"""Shared additive migration for durable first-episode imports."""

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.db.types import AppDateTime

_TABLE = "podcast_feeds"
_INDEX = "idx_podcast_feed_episode_import_due"
EPISODE_IMPORT_COLUMNS = (
    "episode_import_status",
    "episode_import_due_at",
    "episode_import_token",
)


def upgrade_podcast_episode_import_v1(connection) -> None:
    inspector = sa.inspect(connection)
    existing = {column["name"] for column in inspector.get_columns(_TABLE)}
    op = Operations(MigrationContext.configure(connection))
    columns = (
        sa.Column(
            EPISODE_IMPORT_COLUMNS[0],
            sa.String(16),
            nullable=False,
            server_default="ready",
        ),
        sa.Column(EPISODE_IMPORT_COLUMNS[1], AppDateTime()),
        sa.Column(EPISODE_IMPORT_COLUMNS[2], sa.String(32)),
    )
    for column in columns:
        if column.name not in existing:
            op.add_column(_TABLE, column)
    if not any(index["name"] == _INDEX for index in inspector.get_indexes(_TABLE)):
        due = sa.text("episode_import_due_at IS NOT NULL")
        op.create_index(
            _INDEX,
            _TABLE,
            ["episode_import_due_at"],
            sqlite_where=due,
            postgresql_where=due,
        )


def downgrade_podcast_episode_import_v1(connection) -> None:
    op = Operations(MigrationContext.configure(connection))
    op.drop_index(_INDEX, table_name=_TABLE)
    for column in reversed(EPISODE_IMPORT_COLUMNS):
        op.drop_column(_TABLE, column)
