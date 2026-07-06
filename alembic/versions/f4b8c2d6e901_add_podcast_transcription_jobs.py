"""add podcast transcription jobs

Revision ID: f4b8c2d6e901
Revises: e7b9c2d4a6f0
Create Date: 2026-07-06 04:05:00.000000
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "f4b8c2d6e901"
down_revision: Union[str, Sequence[str], None] = "e7b9c2d4a6f0"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "podcast_transcription_jobs",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("trigger", sa.String(length=40), nullable=True),
        sa.Column("provider", sa.String(length=80), nullable=True),
        sa.Column("error_code", sa.String(length=80), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("completed_at", sa.TIMESTAMP(timezone=True), nullable=True),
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
    )
    op.create_index(
        op.f("ix_podcast_transcription_jobs_user_id"),
        "podcast_transcription_jobs",
        ["user_id"],
        unique=False,
    )
    op.create_index(
        "idx_ptj_user_episode_status",
        "podcast_transcription_jobs",
        ["user_id", "episode_id", "status"],
        unique=False,
    )
    op.create_index(
        "idx_ptj_user_updated",
        "podcast_transcription_jobs",
        ["user_id", "updated_at"],
        unique=False,
    )
    op.create_index(
        "uq_ptj_active_user_episode",
        "podcast_transcription_jobs",
        ["user_id", "episode_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        sqlite_where=sa.text("status IN ('queued', 'running')"),
    )


def downgrade() -> None:
    op.drop_index("uq_ptj_active_user_episode", table_name="podcast_transcription_jobs")
    op.drop_index("idx_ptj_user_updated", table_name="podcast_transcription_jobs")
    op.drop_index("idx_ptj_user_episode_status", table_name="podcast_transcription_jobs")
    op.drop_index(
        op.f("ix_podcast_transcription_jobs_user_id"),
        table_name="podcast_transcription_jobs",
    )
    op.drop_table("podcast_transcription_jobs")
