"""podcast single current progress

Revision ID: c9f1a2b3d4e5
Revises: b8d4f2a6c9e1
Create Date: 2026-04-27 00:00:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c9f1a2b3d4e5"
down_revision: Union[str, Sequence[str], None] = "b8d4f2a6c9e1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("DELETE FROM content_progress_cursors WHERE source_type = 'podcast'")

    with op.batch_alter_table("podcast_episode_progress") as batch_op:
        batch_op.alter_column(
            "resume_position_seconds",
            new_column_name="position_seconds",
            existing_type=sa.Float(),
            existing_nullable=False,
        )
        batch_op.drop_column("furthest_position_seconds")

    op.drop_index("ix_user_episode_device", table_name="user_episode_states")
    op.drop_index("idx_ues_user_listened", table_name="user_episode_states")
    op.drop_table("user_episode_states")


def downgrade() -> None:
    op.create_table(
        "user_episode_states",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column(
            "current_position_seconds",
            sa.Float(),
            server_default="0",
            nullable=False,
        ),
        sa.Column("is_finished", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("device_id", sa.String(), nullable=True),
        sa.Column("device_type", sa.String(), nullable=True),
        sa.Column("last_synced_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("local_version", sa.Integer(), server_default="0", nullable=True),
        sa.Column("playback_rate", sa.Float(), server_default="1.0", nullable=True),
        sa.Column(
            "listened_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["episode_id"], ["podcast_episodes.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "episode_id", name="uq_user_episode_state"),
    )
    op.create_index(
        "idx_ues_user_listened",
        "user_episode_states",
        ["user_id", "listened_at"],
        unique=False,
    )
    op.create_index(
        "ix_user_episode_device",
        "user_episode_states",
        ["user_id", "episode_id", "device_id"],
        unique=False,
    )

    with op.batch_alter_table("podcast_episode_progress") as batch_op:
        batch_op.add_column(
            sa.Column("furthest_position_seconds", sa.Float(), server_default="0")
        )
        batch_op.alter_column(
            "position_seconds",
            new_column_name="resume_position_seconds",
            existing_type=sa.Float(),
            existing_nullable=False,
        )

    op.execute(
        """
        UPDATE podcast_episode_progress
        SET furthest_position_seconds = resume_position_seconds
        """
    )
    with op.batch_alter_table("podcast_episode_progress") as batch_op:
        batch_op.alter_column(
            "furthest_position_seconds",
            server_default=None,
            existing_type=sa.Float(),
            existing_nullable=True,
        )
