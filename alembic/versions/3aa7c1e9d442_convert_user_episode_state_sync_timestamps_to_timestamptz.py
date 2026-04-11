"""convert_user_episode_state_sync_timestamps_to_timestamptz

Revision ID: 3aa7c1e9d442
Revises: 0f4d2b6c8a91
Create Date: 2026-04-11 11:45:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "3aa7c1e9d442"
down_revision: Union[str, Sequence[str], None] = "0f4d2b6c8a91"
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
        table="user_episode_states",
        column="last_synced_at",
        source_timezone="UTC",
    )
    _alter_to_timestamptz(
        table="user_episode_states",
        column="listened_at",
        source_timezone="Asia/Shanghai",
    )


def downgrade() -> None:
    _alter_to_timestamp(table="user_episode_states", column="listened_at")
    _alter_to_timestamp(table="user_episode_states", column="last_synced_at")
