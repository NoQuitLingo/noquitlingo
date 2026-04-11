"""convert_podcast_session_v2_timestamps_to_timestamptz

Revision ID: 0f4d2b6c8a91
Revises: 6c2f9a1b4d3e
Create Date: 2026-04-11 11:40:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "0f4d2b6c8a91"
down_revision: Union[str, Sequence[str], None] = "6c2f9a1b4d3e"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _alter_to_timestamptz(*, table: str, column: str, source_timezone: str) -> None:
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
    _alter_to_timestamptz(
        table="podcast_listening_sessions",
        column="ended_at",
        source_timezone="UTC",
    )
    _alter_to_timestamptz(
        table="podcast_listening_sessions",
        column="last_server_ts",
        source_timezone="UTC",
    )


def downgrade() -> None:
    _alter_to_timestamp(table="podcast_listening_sessions", column="last_server_ts")
    _alter_to_timestamp(table="podcast_listening_sessions", column="ended_at")
