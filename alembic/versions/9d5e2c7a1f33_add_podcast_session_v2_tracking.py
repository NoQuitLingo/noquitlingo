"""add_podcast_session_v2_tracking

Revision ID: 9d5e2c7a1f33
Revises: 8d1f4c7b2e90
Create Date: 2026-03-27 19:50:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "9d5e2c7a1f33"
down_revision: Union[str, Sequence[str], None] = "8d1f4c7b2e90"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "podcast_listening_sessions",
        sa.Column("tracking_version", sa.Integer(), server_default="1", nullable=False),
    )
    op.add_column(
        "podcast_listening_sessions",
        sa.Column("session_token_hash", sa.Text(), nullable=True),
    )
    op.add_column(
        "podcast_listening_sessions",
        sa.Column("last_seq", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column(
        "podcast_listening_sessions",
        sa.Column("last_client_ts_ms", sa.BigInteger(), nullable=True),
    )
    op.add_column(
        "podcast_listening_sessions",
        sa.Column("last_server_ts", sa.TIMESTAMP(), nullable=True),
    )
    op.add_column(
        "podcast_listening_sessions",
        sa.Column(
            "last_is_playing",
            sa.Boolean(),
            server_default="false",
            nullable=False,
        ),
    )
    op.add_column(
        "podcast_listening_sessions",
        sa.Column(
            "last_playback_rate",
            sa.Float(),
            server_default="1.0",
            nullable=False,
        ),
    )

    op.create_table(
        "podcast_listening_deltas",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("delta_seconds", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("occurred_at", sa.TIMESTAMP(), nullable=False),
        sa.Column("ingest_source", sa.String(length=20), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["episode_id"], ["podcast_episodes.id"]),
        sa.ForeignKeyConstraint(["session_id"], ["podcast_listening_sessions.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("session_id", "seq", name="uq_pld_session_seq"),
    )

    op.create_index(
        "idx_pld_user_occurred",
        "podcast_listening_deltas",
        ["user_id", "occurred_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("idx_pld_user_occurred", table_name="podcast_listening_deltas")
    op.drop_table("podcast_listening_deltas")

    op.drop_column("podcast_listening_sessions", "last_playback_rate")
    op.drop_column("podcast_listening_sessions", "last_is_playing")
    op.drop_column("podcast_listening_sessions", "last_server_ts")
    op.drop_column("podcast_listening_sessions", "last_client_ts_ms")
    op.drop_column("podcast_listening_sessions", "last_seq")
    op.drop_column("podcast_listening_sessions", "session_token_hash")
    op.drop_column("podcast_listening_sessions", "tracking_version")
