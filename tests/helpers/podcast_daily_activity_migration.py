from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def load_compact_podcast_activity_migration():
    path = (
        Path(__file__).parents[2]
        / "alembic"
        / "versions"
        / "e9a4c7d2b6f1_compact_podcast_activity.py"
    )
    spec = spec_from_file_location("compact_podcast_activity", path)
    assert spec is not None and spec.loader is not None
    module = module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def create_compact_podcast_parent_schema(connection: sa.Connection) -> None:
    metadata = sa.MetaData()
    sa.Table(
        "podcast_episodes",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
    )
    sa.Table(
        "podcast_listening_sessions",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("episode_id", sa.Integer, sa.ForeignKey("podcast_episodes.id")),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
        sa.Column("total_active_seconds", sa.Integer, nullable=False, default=0),
        sa.Column("tracking_version", sa.Integer, nullable=False, default=1),
        sa.Column(
            "listening_mode",
            sa.Text,
            nullable=False,
            server_default="normal",
        ),
        sa.Column("last_seq", sa.Integer, nullable=False, default=0),
        sa.Column("last_server_ts", sa.DateTime(timezone=True)),
    )
    sa.Table(
        "podcast_listening_deltas",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column(
            "session_id",
            sa.Integer,
            sa.ForeignKey("podcast_listening_sessions.id"),
            nullable=False,
        ),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column(
            "episode_id",
            sa.Integer,
            sa.ForeignKey("podcast_episodes.id"),
            nullable=False,
        ),
        sa.Column("seq", sa.Integer, nullable=False),
        sa.Column("delta_seconds", sa.Integer, nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ingest_source", sa.String(20), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("session_id", "seq", name="uq_pld_session_seq"),
    )
    sa.Index(
        "idx_pld_user_occurred",
        metadata.tables["podcast_listening_deltas"].c.user_id,
        metadata.tables["podcast_listening_deltas"].c.occurred_at,
    )
    sa.Table(
        "content_activity_daily",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("source_type", sa.Text, nullable=False),
        sa.Column("source_id", sa.Text, nullable=False),
        sa.Column("mode", sa.Text, nullable=False),
        sa.Column("local_date", sa.Date, nullable=False),
        sa.Column("active_seconds", sa.Integer, nullable=False, default=0),
        sa.Column("word_count_delta", sa.Integer, nullable=False, default=0),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "mode IN ('reading', 'sentence_study', 'youtube')",
            name="ck_content_activity_daily_mode",
        ),
        sa.CheckConstraint(
            "active_seconds >= 0",
            name="ck_content_activity_daily_active_seconds",
        ),
        sa.UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            "mode",
            "local_date",
            name="uq_content_activity_daily_user_source_mode_date",
        ),
    )
    sa.Table(
        "practice_days",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("user_id", sa.Text, nullable=False),
        sa.Column("local_date", sa.Date, nullable=False),
        sa.Column("timezone", sa.Text, nullable=False),
    )
    metadata.create_all(connection)


def run_migration(connection: sa.Connection, operation) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        operation()
