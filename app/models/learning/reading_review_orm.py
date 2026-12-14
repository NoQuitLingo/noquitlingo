from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    JSON,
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


class ReadingReviewItem(Base):
    __tablename__ = "reading_review_items"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint(
            "user_id",
            "unit_source_id",
            name="uq_reading_review_user_unit",
        ),
        UniqueConstraint(
            "schedule_id",
            name="uq_reading_review_schedule",
        ),
        Index("idx_reading_review_user_enrolled", "user_id", "enrolled_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    schedule_id: Mapped[int] = mapped_column(
        ForeignKey("review_schedules.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    learning_language: Mapped[str] = learning_language_column()
    unit_source_id: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    subtitle: Mapped[str | None] = mapped_column(Text, nullable=True)
    enrolled_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSON, nullable=False, default=dict
    )

    schedule: Mapped["ReviewSchedule"] = relationship()
    evidence: Mapped[list["ReadingReviewEvidence"]] = relationship(
        back_populates="review_item",
        cascade="all, delete-orphan",
    )
    sessions: Mapped[list["ReadingReviewSession"]] = relationship(
        back_populates="review_item",
        cascade="all, delete-orphan",
    )


class ReadingReviewEvidence(Base):
    __tablename__ = "reading_review_evidence"
    __table_args__ = (
        UniqueConstraint(
            "review_item_id",
            "evidence_key",
            name="uq_reading_review_evidence_item_key",
        ),
        CheckConstraint(
            "query_type IN ('word', 'phrase')",
            name="ck_reading_review_evidence_query_type",
        ),
        Index(
            "idx_reading_review_evidence_query",
            "query_type",
            "normalized_query",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    review_item_id: Mapped[int] = mapped_column(
        ForeignKey("reading_review_items.id", ondelete="CASCADE"), nullable=False
    )
    evidence_key: Mapped[str] = mapped_column(Text, nullable=False)
    query_type: Mapped[str] = mapped_column(Text, nullable=False)
    normalized_query: Mapped[str] = mapped_column(Text, nullable=False)
    sentence_index: Mapped[int] = mapped_column(Integer, nullable=False)
    sentence_text: Mapped[str] = mapped_column(Text, nullable=False)
    occurrence_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    first_observed_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    last_observed_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSON, nullable=False, default=dict
    )

    review_item: Mapped[ReadingReviewItem] = relationship(back_populates="evidence")


class ReadingReviewSession(Base):
    __tablename__ = "reading_review_sessions"
    __table_args__ = (
        CheckConstraint(
            "status IN ('unfinished', 'completed')",
            name="ck_reading_review_sessions_status",
        ),
        Index(
            "idx_reading_review_sessions_item_started",
            "review_item_id",
            "started_at",
        ),
        partial_index(
            "uq_reading_review_unfinished_session",
            "review_item_id",
            unique=True,
            where=text("status = 'unfinished'"),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    review_item_id: Mapped[int] = mapped_column(
        ForeignKey("reading_review_items.id", ondelete="CASCADE"), nullable=False
    )
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="unfinished", server_default=text("'unfinished'")
    )
    started_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(AppDateTime(), nullable=True)
    progress_state: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    progress_updated_at: Mapped[datetime | None] = mapped_column(
        AppDateTime(), nullable=True
    )
    transition_id: Mapped[int | None] = mapped_column(
        ForeignKey("review_transitions.id", ondelete="SET NULL"),
        nullable=True,
        unique=True,
    )
    signal_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rating: Mapped[str | None] = mapped_column(Text, nullable=True)
    rating_mapper_version: Mapped[str | None] = mapped_column(Text, nullable=True)
    completed_response: Mapped[dict[str, Any] | None] = mapped_column(
        JSON, nullable=True
    )

    review_item: Mapped[ReadingReviewItem] = relationship(back_populates="sessions")
    signals: Mapped[list["ReadingReviewSessionSignal"]] = relationship(
        back_populates="session",
        cascade="all, delete-orphan",
    )


class ReadingReviewSessionSignal(Base):
    __tablename__ = "reading_review_session_signals"
    __table_args__ = (
        UniqueConstraint(
            "session_id",
            "signal_key",
            name="uq_reading_review_session_signal_key",
        ),
        CheckConstraint(
            "query_type IN ('word', 'phrase')",
            name="ck_reading_review_session_signals_query_type",
        ),
        Index("idx_reading_review_session_signals_session", "session_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[int] = mapped_column(
        ForeignKey("reading_review_sessions.id", ondelete="CASCADE"), nullable=False
    )
    evidence_id: Mapped[int] = mapped_column(
        ForeignKey("reading_review_evidence.id", ondelete="CASCADE"), nullable=False
    )
    signal_key: Mapped[str] = mapped_column(Text, nullable=False)
    query_type: Mapped[str] = mapped_column(Text, nullable=False)
    normalized_query: Mapped[str] = mapped_column(Text, nullable=False)
    sentence_index: Mapped[int] = mapped_column(Integer, nullable=False)
    sentence_text: Mapped[str] = mapped_column(Text, nullable=False)
    observed_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSON, nullable=False, default=dict
    )

    session: Mapped[ReadingReviewSession] = relationship(back_populates="signals")


from app.models.learning.review_scheduling_orm import ReviewSchedule  # noqa: E402
