from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import (
    Float,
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
from app.db.types import AppDateTime
from app.db.learning_language import learning_language_check, learning_language_column
from app.db.indexes import partial_index


class ContentReviewItem(Base):
    __tablename__ = "content_review_items"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint(
            "user_id",
            "learning_language",
            "review_type",
            "content_scope_id",
            name="uq_content_review_item_scope",
        ),
        Index(
            "idx_content_review_user_type_due",
            "user_id",
            "review_type",
            "next_due_at",
        ),
        Index(
            "idx_content_review_user_status_updated",
            "user_id",
            "status",
            "updated_at",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, index=True)
    review_type: Mapped[str] = mapped_column(Text)
    source_type: Mapped[str] = mapped_column(Text)
    learning_language: Mapped[str] = learning_language_column()
    content_scope_id: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    subtitle: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(Text, default="active")
    current_stage: Mapped[int] = mapped_column(Integer, default=0)
    next_due_at: Mapped[datetime] = mapped_column(AppDateTime)
    last_reviewed_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )
    metadata_json: Mapped[Dict[str, Any]] = mapped_column(
        "metadata", JSON, default=dict
    )

    signals: Mapped[List["ContentReviewSignal"]] = relationship(
        "ContentReviewSignal",
        back_populates="review_item",
        cascade="all, delete-orphan",
    )
    sessions: Mapped[List["ContentReviewSession"]] = relationship(
        "ContentReviewSession",
        back_populates="review_item",
        cascade="all, delete-orphan",
    )


class ContentReviewSignal(Base):
    __tablename__ = "content_review_signals"
    __table_args__ = (
        UniqueConstraint(
            "review_item_id",
            "signal_key",
            name="uq_content_review_signal_item_key",
        ),
        Index(
            "idx_content_review_signal_user_item",
            "user_id",
            "review_item_id",
        ),
        Index(
            "idx_content_review_signal_user_type_marked",
            "user_id",
            "signal_type",
            "last_marked_at",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    review_item_id: Mapped[int] = mapped_column(
        ForeignKey("content_review_items.id", ondelete="CASCADE")
    )
    user_id: Mapped[str] = mapped_column(Text, index=True)
    signal_type: Mapped[str] = mapped_column(Text)
    signal_key: Mapped[str] = mapped_column(Text)
    sentence_index: Mapped[int] = mapped_column(Integer, default=0)
    sentence_text: Mapped[str] = mapped_column(Text)
    signal_text: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    start_time_seconds: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    end_time_seconds: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    mark_count: Mapped[int] = mapped_column(Integer, default=0)
    review_fail_count: Mapped[int] = mapped_column(Integer, default=0)
    last_marked_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    last_review_failed_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    metadata_json: Mapped[Dict[str, Any]] = mapped_column(
        "metadata", JSON, default=dict
    )

    review_item: Mapped["ContentReviewItem"] = relationship(
        "ContentReviewItem", back_populates="signals"
    )


class ContentReviewSession(Base):
    __tablename__ = "content_review_sessions"
    __table_args__ = (
        Index(
            "idx_content_review_sessions_user_status_started",
            "user_id",
            "status",
            "started_at",
        ),
        Index(
            "idx_content_review_sessions_item_started",
            "review_item_id",
            "started_at",
        ),
        partial_index(
            "uq_content_review_active_session",
            "review_item_id",
            "user_id",
            unique=True,
            where=text("status = 'active'"),
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    review_item_id: Mapped[int] = mapped_column(
        ForeignKey("content_review_items.id", ondelete="CASCADE")
    )
    user_id: Mapped[str] = mapped_column(Text, index=True)
    review_type: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default="active")
    started_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    ended_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    signal_count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    result_stage: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    result_next_due_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    progress_state: Mapped[Optional[Dict[str, Any]]] = mapped_column(
        JSON, nullable=True
    )
    progress_updated_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    result_summary: Mapped[Optional[Dict[str, Any]]] = mapped_column(
        JSON, nullable=True
    )

    review_item: Mapped["ContentReviewItem"] = relationship(
        "ContentReviewItem", back_populates="sessions"
    )
