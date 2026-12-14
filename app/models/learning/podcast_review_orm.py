from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.db import Base
from app.db.indexes import partial_index
from app.db.types import AppDateTime
from app.db.learning_language import learning_language_check, learning_language_column


class PodcastReviewEvidence(Base):
    """Durable learning evidence collected during Podcast Intensive Listening."""

    __tablename__ = "podcast_review_evidence"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint(
            "user_id",
            "learning_language",
            "episode_id",
            "session_key",
            "evidence_key",
            name="uq_podcast_review_evidence_key",
        ),
        CheckConstraint(
            "kind IN ('manual_clip', 'unclear', 'lookup', 'bookmark', "
            "'replay', 'slow_playback', 'subtitle_reveal', 'repeated_replay', "
            "'practice_loop')",
            name="ck_podcast_review_evidence_kind",
        ),
        Index(
            "idx_podcast_review_evidence_episode_time",
            "user_id",
            "episode_id",
            "session_key",
            "observed_at",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    episode_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_episodes.id", ondelete="CASCADE"), nullable=False
    )
    session_key: Mapped[str] = mapped_column(Text, nullable=False)
    learning_language: Mapped[str] = learning_language_column()
    transcript_revision: Mapped[str | None] = mapped_column(Text, nullable=True)
    evidence_key: Mapped[str] = mapped_column(Text, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    observed_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    position_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    start_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    end_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    sentence_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sentence_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    occurrence_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSON, nullable=False, default=dict
    )
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class PodcastClipPlan(Base):
    __tablename__ = "podcast_clip_plans"
    __table_args__ = (
        learning_language_check(),
        CheckConstraint(
            "status IN ('draft', 'confirmed')",
            name="ck_podcast_clip_plans_status",
        ),
        CheckConstraint(
            "coverage BETWEEN 0 AND 3", name="ck_podcast_clip_plans_coverage"
        ),
        Index(
            "idx_podcast_clip_plans_user_episode",
            "user_id",
            "episode_id",
            "created_at",
        ),
        UniqueConstraint(
            "user_id",
            "learning_language",
            "episode_id",
            "session_key",
            "batch_number",
            name="uq_podcast_clip_plan_session_batch",
        ),
        partial_index(
            "uq_podcast_clip_plan_active_draft",
            "user_id",
            "learning_language",
            "episode_id",
            "session_key",
            unique=True,
            where=text("status = 'draft'"),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    episode_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_episodes.id", ondelete="CASCADE"), nullable=False
    )
    session_key: Mapped[str] = mapped_column(Text, nullable=False)
    learning_language: Mapped[str] = learning_language_column()
    transcript_revision: Mapped[str | None] = mapped_column(Text, nullable=True)
    batch_number: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="draft", server_default=text("'draft'")
    )
    revision: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    coverage: Mapped[int] = mapped_column(Integer, nullable=False)
    algorithm_version: Mapped[str] = mapped_column(Text, nullable=False)
    candidate_snapshot: Mapped[list[dict[str, Any]]] = mapped_column(
        JSON, nullable=False, default=list
    )
    selected_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    selected_candidate_keys: Mapped[list[str]] = mapped_column(
        JSON, nullable=False, default=list
    )
    confirmation_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(AppDateTime(), nullable=True)

    clips: Mapped[list["PodcastReviewClip"]] = relationship(
        back_populates="plan", cascade="all, delete-orphan"
    )


class PodcastReviewClipAsset(Base):
    __tablename__ = "podcast_review_clip_assets"
    __table_args__ = (
        UniqueConstraint(
            "owner_user_id", "sha256", name="uq_podcast_review_clip_asset_hash"
        ),
        UniqueConstraint(
            "owner_user_id",
            "source_sha256",
            name="uq_podcast_review_clip_asset_source_hash",
        ),
        CheckConstraint(
            "(managed_object_id IS NOT NULL AND relative_path IS NULL) OR "
            "(managed_object_id IS NULL AND relative_path IS NOT NULL)",
            name="ck_podcast_review_clip_asset_storage",
        ),
        Index("idx_podcast_review_clip_asset_owner", "owner_user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    sha256: Mapped[str] = mapped_column(Text, nullable=False)
    source_sha256: Mapped[str] = mapped_column(Text, nullable=False)
    relative_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    managed_object_id: Mapped[str | None] = mapped_column(
        String(32),
        ForeignKey(
            "managed_objects.id",
            name="fk_podcast_review_clip_asset_object",
            ondelete="RESTRICT",
        ),
        nullable=True,
    )
    mime_type: Mapped[str] = mapped_column(Text, nullable=False)
    byte_size: Mapped[int] = mapped_column(Integer, nullable=False)
    duration_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )


class PodcastReviewClip(Base):
    __tablename__ = "podcast_review_clips"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint(
            "user_id",
            "learning_language",
            "clip_key",
            name="uq_podcast_review_clip_user_key",
        ),
        CheckConstraint(
            "status IN ('awaiting_upload', 'ready_new', 'scheduled', 'upload_failed')",
            name="ck_podcast_review_clips_status",
        ),
        CheckConstraint(
            "end_seconds > start_seconds AND end_seconds - start_seconds <= 30.001",
            name="ck_podcast_review_clips_bounds",
        ),
        CheckConstraint(
            "(origin = 'plan' AND plan_id IS NOT NULL) OR "
            "(origin = 'recent_capture' AND plan_id IS NULL)",
            name="ck_podcast_review_clips_origin",
        ),
        Index("idx_podcast_review_clips_inventory", "user_id", "status", "created_at"),
        Index("idx_podcast_review_clips_episode", "user_id", "episode_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    plan_id: Mapped[int | None] = mapped_column(
        ForeignKey("podcast_clip_plans.id", ondelete="CASCADE"), nullable=True
    )
    origin: Mapped[str] = mapped_column(
        Text, nullable=False, default="plan", server_default=text("'plan'")
    )
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    episode_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_episodes.id", ondelete="CASCADE"), nullable=False
    )
    learning_language: Mapped[str] = learning_language_column()
    transcript_revision: Mapped[str | None] = mapped_column(Text, nullable=True)
    clip_key: Mapped[str] = mapped_column(Text, nullable=False)
    candidate_key: Mapped[str] = mapped_column(Text, nullable=False)
    start_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    end_seconds: Mapped[float] = mapped_column(Float, nullable=False)
    transcript: Mapped[str] = mapped_column(Text, nullable=False)
    timed_spans: Mapped[list[dict[str, int]] | None] = mapped_column(
        JSON(none_as_null=True), nullable=True
    )
    previous_context: Mapped[str | None] = mapped_column(Text, nullable=True)
    next_context: Mapped[str | None] = mapped_column(Text, nullable=True)
    reasons: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    score: Mapped[float] = mapped_column(Float, nullable=False)
    is_manual: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    status: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        default="awaiting_upload",
        server_default=text("'awaiting_upload'"),
    )
    asset_id: Mapped[int | None] = mapped_column(
        ForeignKey("podcast_review_clip_assets.id", ondelete="SET NULL"), nullable=True
    )
    source_sha256: Mapped[str | None] = mapped_column(Text, nullable=True)
    upload_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    upload_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
    ready_at: Mapped[datetime | None] = mapped_column(AppDateTime(), nullable=True)

    plan: Mapped[PodcastClipPlan | None] = relationship(back_populates="clips")
    asset: Mapped[PodcastReviewClipAsset | None] = relationship()
    review_item: Mapped["PodcastReviewItem | None"] = relationship(
        back_populates="clip", uselist=False
    )


class PodcastReviewItem(Base):
    __tablename__ = "podcast_review_items"
    __table_args__ = (
        UniqueConstraint("clip_id", name="uq_podcast_review_item_clip"),
        UniqueConstraint("schedule_id", name="uq_podcast_review_item_schedule"),
        Index("idx_podcast_review_items_user_enrolled", "user_id", "enrolled_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    clip_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_review_clips.id", ondelete="CASCADE"), nullable=False
    )
    schedule_id: Mapped[int] = mapped_column(
        ForeignKey("review_schedules.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    enrolled_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)

    clip: Mapped[PodcastReviewClip] = relationship(back_populates="review_item")
    schedule: Mapped["ReviewSchedule"] = relationship()


class PodcastReviewSession(Base):
    __tablename__ = "podcast_review_sessions"
    __table_args__ = (
        CheckConstraint(
            "queue_kind IN ('new', 'due')", name="ck_podcast_review_sessions_kind"
        ),
        CheckConstraint(
            "status IN ('active', 'completed')",
            name="ck_podcast_review_sessions_status",
        ),
        partial_index(
            "uq_podcast_review_active_session",
            "user_id",
            "queue_kind",
            "scope_key",
            unique=True,
            where=text("status = 'active'"),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    queue_kind: Mapped[str] = mapped_column(Text, nullable=False)
    scope_key: Mapped[str] = mapped_column(
        Text, nullable=False, default="global", server_default=text("'global'")
    )
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="active", server_default=text("'active'")
    )
    started_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(AppDateTime(), nullable=True)

    items: Mapped[list["PodcastReviewSessionItem"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
        order_by="PodcastReviewSessionItem.position",
    )


class PodcastReviewSessionItem(Base):
    __tablename__ = "podcast_review_session_items"
    __table_args__ = (
        UniqueConstraint(
            "session_id", "position", name="uq_podcast_review_session_position"
        ),
        UniqueConstraint(
            "session_id", "clip_id", name="uq_podcast_review_session_clip"
        ),
        CheckConstraint(
            "status IN ('pending', 'answered')",
            name="ck_podcast_review_session_items_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_review_sessions.id", ondelete="CASCADE"), nullable=False
    )
    clip_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_review_clips.id", ondelete="CASCADE"), nullable=False
    )
    review_item_id: Mapped[int | None] = mapped_column(
        ForeignKey("podcast_review_items.id", ondelete="CASCADE"), nullable=True
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="pending", server_default=text("'pending'")
    )

    session: Mapped[PodcastReviewSession] = relationship(back_populates="items")
    clip: Mapped[PodcastReviewClip] = relationship()
    review_item: Mapped[PodcastReviewItem | None] = relationship()
    answer: Mapped["PodcastReviewAnswer | None"] = relationship(
        back_populates="session_item", uselist=False
    )


class PodcastReviewAnswer(Base):
    __tablename__ = "podcast_review_answers"
    __table_args__ = (
        UniqueConstraint(
            "session_item_id", name="uq_podcast_review_answer_session_item"
        ),
        UniqueConstraint("transition_id", name="uq_podcast_review_answer_transition"),
        CheckConstraint(
            "outcome IN ('understood', 'still_unclear')",
            name="ck_podcast_review_answers_outcome",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_item_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_review_session_items.id", ondelete="CASCADE"),
        nullable=False,
    )
    review_item_id: Mapped[int] = mapped_column(
        ForeignKey("podcast_review_items.id", ondelete="CASCADE"), nullable=False
    )
    transition_id: Mapped[int] = mapped_column(
        ForeignKey("review_transitions.id", ondelete="CASCADE"), nullable=False
    )
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    assistance: Mapped[dict[str, Any]] = mapped_column(
        JSON, nullable=False, default=dict
    )
    rating: Mapped[str] = mapped_column(Text, nullable=False)
    rating_mapper_version: Mapped[str] = mapped_column(Text, nullable=False)
    answered_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)

    session_item: Mapped[PodcastReviewSessionItem] = relationship(
        back_populates="answer"
    )


from app.models.learning.review_scheduling_orm import ReviewSchedule  # noqa: E402
