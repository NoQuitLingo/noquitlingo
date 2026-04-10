"""convert_study_analytics_timestamps_to_timestamptz

Revision ID: 6c2f9a1b4d3e
Revises: 5f1e8b2c9d44
Create Date: 2026-04-10 20:52:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "6c2f9a1b4d3e"
down_revision: Union[str, Sequence[str], None] = "5f1e8b2c9d44"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _alter_to_timestamptz(
    *,
    table: str,
    column: str,
    source_timezone: str,
) -> None:
    op.alter_column(
        table,
        column,
        type_=sa.TIMESTAMP(timezone=True),
        existing_type=sa.TIMESTAMP(),
        postgresql_using=f"timezone('{source_timezone}', {column})",
    )


def _alter_to_timestamp(*, table: str, column: str) -> None:
    op.alter_column(
        table,
        column,
        type_=sa.TIMESTAMP(),
        existing_type=sa.TIMESTAMP(timezone=True),
        postgresql_using=f"timezone('UTC', {column})",
    )


def upgrade() -> None:
    # NOTE:
    # - Historical app writes for server_default(now()) columns are interpreted
    #   as Asia/Shanghai local wall-clock timestamps.
    # - podcast_listening_deltas.occurred_at was written from client epoch/UTC.
    _alter_to_timestamptz(
        table="sentence_learning_records",
        column="created_at",
        source_timezone="Asia/Shanghai",
    )
    _alter_to_timestamptz(
        table="reading_sessions",
        column="started_at",
        source_timezone="Asia/Shanghai",
    )
    _alter_to_timestamptz(
        table="review_logs",
        column="reviewed_at",
        source_timezone="Asia/Shanghai",
    )
    _alter_to_timestamptz(
        table="voice_sessions",
        column="started_at",
        source_timezone="Asia/Shanghai",
    )
    _alter_to_timestamptz(
        table="podcast_listening_sessions",
        column="started_at",
        source_timezone="Asia/Shanghai",
    )
    _alter_to_timestamptz(
        table="podcast_listening_deltas",
        column="occurred_at",
        source_timezone="UTC",
    )


def downgrade() -> None:
    _alter_to_timestamp(table="podcast_listening_deltas", column="occurred_at")
    _alter_to_timestamp(table="podcast_listening_sessions", column="started_at")
    _alter_to_timestamp(table="voice_sessions", column="started_at")
    _alter_to_timestamp(table="review_logs", column="reviewed_at")
    _alter_to_timestamp(table="reading_sessions", column="started_at")
    _alter_to_timestamp(table="sentence_learning_records", column="created_at")
