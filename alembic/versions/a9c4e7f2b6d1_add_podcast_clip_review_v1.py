"""Add Podcast Clip Review V1 domain tables.

Revision ID: a9c4e7f2b6d1
Revises: e2b7c9d4f601
Create Date: 2026-08-29 10:00:00.000000
"""

from __future__ import annotations

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "a9c4e7f2b6d1"
down_revision: Union[str, Sequence[str], None] = "e2b7c9d4f601"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "podcast_review_evidence",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("session_key", sa.Text(), nullable=False),
        sa.Column("evidence_key", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("observed_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("position_seconds", sa.Float(), nullable=True),
        sa.Column("start_seconds", sa.Float(), nullable=True),
        sa.Column("end_seconds", sa.Float(), nullable=True),
        sa.Column("sentence_index", sa.Integer(), nullable=True),
        sa.Column("sentence_text", sa.Text(), nullable=True),
        sa.Column("occurrence_count", sa.Integer(), server_default="1", nullable=False),
        sa.Column("metadata", sa.JSON(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "kind IN ('manual_clip', 'unclear', 'lookup', 'bookmark', "
            "'replay', 'slow_playback')",
            name="ck_podcast_review_evidence_kind",
        ),
        sa.ForeignKeyConstraint(
            ["episode_id"], ["podcast_episodes.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "episode_id",
            "session_key",
            "evidence_key",
            name="uq_podcast_review_evidence_key",
        ),
    )
    op.create_index(
        "ix_podcast_review_evidence_user_id", "podcast_review_evidence", ["user_id"]
    )
    op.create_index(
        "idx_podcast_review_evidence_episode_time",
        "podcast_review_evidence",
        ["user_id", "episode_id", "session_key", "observed_at"],
    )

    op.create_table(
        "podcast_clip_plans",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("session_key", sa.Text(), nullable=False),
        sa.Column("batch_number", sa.Integer(), server_default="1", nullable=False),
        sa.Column(
            "status", sa.Text(), server_default=sa.text("'draft'"), nullable=False
        ),
        sa.Column("coverage", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), server_default="1", nullable=False),
        sa.Column("algorithm_version", sa.Text(), nullable=False),
        sa.Column("candidate_snapshot", sa.JSON(), nullable=False),
        sa.Column("selected_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("selected_candidate_keys", sa.JSON(), nullable=False),
        sa.Column("confirmation_key", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("confirmed_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('draft', 'confirmed')", name="ck_podcast_clip_plans_status"
        ),
        sa.CheckConstraint(
            "coverage BETWEEN 0 AND 3", name="ck_podcast_clip_plans_coverage"
        ),
        sa.ForeignKeyConstraint(
            ["episode_id"], ["podcast_episodes.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "episode_id",
            "session_key",
            "batch_number",
            name="uq_podcast_clip_plan_session_batch",
        ),
    )
    op.create_index("ix_podcast_clip_plans_user_id", "podcast_clip_plans", ["user_id"])
    op.create_index(
        "idx_podcast_clip_plans_user_episode",
        "podcast_clip_plans",
        ["user_id", "episode_id", "created_at"],
    )
    op.create_index(
        "uq_podcast_clip_plan_active_draft",
        "podcast_clip_plans",
        ["user_id", "episode_id", "session_key"],
        unique=True,
        postgresql_where=sa.text("status = 'draft'"),
        sqlite_where=sa.text("status = 'draft'"),
    )

    op.create_table(
        "podcast_review_clip_assets",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("owner_user_id", sa.Text(), nullable=False),
        sa.Column("sha256", sa.Text(), nullable=False),
        sa.Column("source_sha256", sa.Text(), nullable=False),
        sa.Column("relative_path", sa.Text(), nullable=False),
        sa.Column("mime_type", sa.Text(), nullable=False),
        sa.Column("byte_size", sa.Integer(), nullable=False),
        sa.Column("duration_seconds", sa.Float(), nullable=False),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "owner_user_id", "sha256", name="uq_podcast_review_clip_asset_hash"
        ),
        sa.UniqueConstraint(
            "owner_user_id",
            "source_sha256",
            name="uq_podcast_review_clip_asset_source_hash",
        ),
    )
    op.create_index(
        "ix_podcast_review_clip_assets_owner_user_id",
        "podcast_review_clip_assets",
        ["owner_user_id"],
    )
    op.create_index(
        "idx_podcast_review_clip_asset_owner",
        "podcast_review_clip_assets",
        ["owner_user_id", "created_at"],
    )

    op.create_table(
        "podcast_review_clips",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("plan_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("episode_id", sa.Integer(), nullable=False),
        sa.Column("clip_key", sa.Text(), nullable=False),
        sa.Column("candidate_key", sa.Text(), nullable=False),
        sa.Column("start_seconds", sa.Float(), nullable=False),
        sa.Column("end_seconds", sa.Float(), nullable=False),
        sa.Column("transcript", sa.Text(), nullable=False),
        sa.Column("timed_spans", sa.JSON(), nullable=True),
        sa.Column("previous_context", sa.Text(), nullable=True),
        sa.Column("next_context", sa.Text(), nullable=True),
        sa.Column("reasons", sa.JSON(), nullable=False),
        sa.Column("score", sa.Float(), nullable=False),
        sa.Column("is_manual", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column(
            "status",
            sa.Text(),
            server_default=sa.text("'awaiting_upload'"),
            nullable=False,
        ),
        sa.Column("asset_id", sa.Integer(), nullable=True),
        sa.Column("source_sha256", sa.Text(), nullable=True),
        sa.Column("upload_attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("upload_error", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("ready_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('awaiting_upload', 'ready_new', 'scheduled', 'upload_failed')",
            name="ck_podcast_review_clips_status",
        ),
        sa.CheckConstraint(
            "end_seconds > start_seconds AND end_seconds - start_seconds <= 30.001",
            name="ck_podcast_review_clips_bounds",
        ),
        sa.ForeignKeyConstraint(
            ["asset_id"], ["podcast_review_clip_assets.id"], ondelete="SET NULL"
        ),
        sa.ForeignKeyConstraint(
            ["episode_id"], ["podcast_episodes.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["plan_id"], ["podcast_clip_plans.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "clip_key", name="uq_podcast_review_clip_user_key"
        ),
    )
    op.create_index(
        "ix_podcast_review_clips_user_id", "podcast_review_clips", ["user_id"]
    )
    op.create_index(
        "idx_podcast_review_clips_inventory",
        "podcast_review_clips",
        ["user_id", "status", "created_at"],
    )
    op.create_index(
        "idx_podcast_review_clips_episode",
        "podcast_review_clips",
        ["user_id", "episode_id"],
    )

    op.create_table(
        "podcast_review_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("clip_id", sa.Integer(), nullable=False),
        sa.Column("schedule_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("enrolled_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["clip_id"], ["podcast_review_clips.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["schedule_id"], ["review_schedules.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("clip_id", name="uq_podcast_review_item_clip"),
        sa.UniqueConstraint("schedule_id", name="uq_podcast_review_item_schedule"),
    )
    op.create_index(
        "ix_podcast_review_items_user_id", "podcast_review_items", ["user_id"]
    )
    op.create_index(
        "idx_podcast_review_items_user_enrolled",
        "podcast_review_items",
        ["user_id", "enrolled_at"],
    )

    op.create_table(
        "podcast_review_sessions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("queue_kind", sa.Text(), nullable=False),
        sa.Column(
            "status", sa.Text(), server_default=sa.text("'active'"), nullable=False
        ),
        sa.Column(
            "started_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("completed_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.CheckConstraint(
            "queue_kind IN ('new', 'due')", name="ck_podcast_review_sessions_kind"
        ),
        sa.CheckConstraint(
            "status IN ('active', 'completed')",
            name="ck_podcast_review_sessions_status",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_podcast_review_sessions_user_id", "podcast_review_sessions", ["user_id"]
    )
    op.create_index(
        "uq_podcast_review_active_session",
        "podcast_review_sessions",
        ["user_id", "queue_kind"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )

    op.create_table(
        "podcast_review_session_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.Integer(), nullable=False),
        sa.Column("clip_id", sa.Integer(), nullable=False),
        sa.Column("review_item_id", sa.Integer(), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column(
            "status", sa.Text(), server_default=sa.text("'pending'"), nullable=False
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'answered')",
            name="ck_podcast_review_session_items_status",
        ),
        sa.ForeignKeyConstraint(
            ["clip_id"], ["podcast_review_clips.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["review_item_id"], ["podcast_review_items.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["session_id"], ["podcast_review_sessions.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "session_id", "clip_id", name="uq_podcast_review_session_clip"
        ),
        sa.UniqueConstraint(
            "session_id", "position", name="uq_podcast_review_session_position"
        ),
    )

    op.create_table(
        "podcast_review_answers",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("session_item_id", sa.Integer(), nullable=False),
        sa.Column("review_item_id", sa.Integer(), nullable=False),
        sa.Column("transition_id", sa.Integer(), nullable=False),
        sa.Column("outcome", sa.Text(), nullable=False),
        sa.Column("assistance", sa.JSON(), nullable=False),
        sa.Column("rating", sa.Text(), nullable=False),
        sa.Column("rating_mapper_version", sa.Text(), nullable=False),
        sa.Column("answered_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.CheckConstraint(
            "outcome IN ('understood', 'still_unclear')",
            name="ck_podcast_review_answers_outcome",
        ),
        sa.ForeignKeyConstraint(
            ["review_item_id"], ["podcast_review_items.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["session_item_id"], ["podcast_review_session_items.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["transition_id"], ["review_transitions.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "session_item_id", name="uq_podcast_review_answer_session_item"
        ),
        sa.UniqueConstraint(
            "transition_id", name="uq_podcast_review_answer_transition"
        ),
    )


def downgrade() -> None:
    op.drop_table("podcast_review_answers")
    op.drop_table("podcast_review_session_items")
    op.drop_index(
        "uq_podcast_review_active_session", table_name="podcast_review_sessions"
    )
    op.drop_index(
        "ix_podcast_review_sessions_user_id", table_name="podcast_review_sessions"
    )
    op.drop_table("podcast_review_sessions")
    op.drop_index(
        "idx_podcast_review_items_user_enrolled", table_name="podcast_review_items"
    )
    op.drop_index("ix_podcast_review_items_user_id", table_name="podcast_review_items")
    op.drop_table("podcast_review_items")
    op.drop_index("idx_podcast_review_clips_episode", table_name="podcast_review_clips")
    op.drop_index(
        "idx_podcast_review_clips_inventory", table_name="podcast_review_clips"
    )
    op.drop_index("ix_podcast_review_clips_user_id", table_name="podcast_review_clips")
    op.drop_table("podcast_review_clips")
    op.drop_index(
        "idx_podcast_review_clip_asset_owner", table_name="podcast_review_clip_assets"
    )
    op.drop_index(
        "ix_podcast_review_clip_assets_owner_user_id",
        table_name="podcast_review_clip_assets",
    )
    op.drop_table("podcast_review_clip_assets")
    op.drop_index(
        "idx_podcast_clip_plans_user_episode", table_name="podcast_clip_plans"
    )
    op.drop_index("uq_podcast_clip_plan_active_draft", table_name="podcast_clip_plans")
    op.drop_index("ix_podcast_clip_plans_user_id", table_name="podcast_clip_plans")
    op.drop_table("podcast_clip_plans")
    op.drop_index(
        "idx_podcast_review_evidence_episode_time", table_name="podcast_review_evidence"
    )
    op.drop_index(
        "ix_podcast_review_evidence_user_id", table_name="podcast_review_evidence"
    )
    op.drop_table("podcast_review_evidence")
