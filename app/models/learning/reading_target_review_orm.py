"""Contextual Reading targets, review attempts, and bounded assistance evidence.

Legacy review rows remain historical records. These tables own new target reviews;
shared ReviewSchedule/ReviewTransition still own the FSRS state and transitions.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.core.db import Base
from app.db.types import AppDateTime
from app.db.learning_language import learning_language_check, learning_language_column


class ReadingReviewTarget(Base):
    __tablename__ = "reading_review_targets"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint("id", "user_id", name="uq_reading_target_account"),
        UniqueConstraint("schedule_id", name="uq_reading_target_schedule"),
        UniqueConstraint(
            "user_id",
            "learning_language",
            "source_id",
            "sentence_index",
            "kind",
            "lexical_key",
            name="uq_reading_target_context",
        ),
        CheckConstraint(
            "kind IN ('word', 'phrase', 'sentence')", name="ck_reading_target_kind"
        ),
        CheckConstraint("sentence_index >= 0", name="ck_reading_target_index"),
        CheckConstraint(
            "material_status IN ('canonical', 'unresolved')",
            name="ck_reading_target_material_status",
        ),
        CheckConstraint(
            "(kind = 'sentence' AND lexical_key = '') OR "
            "(kind IN ('word', 'phrase') AND lexical_key <> '')",
            name="ck_reading_target_lexical_key",
        ),
        Index("idx_reading_target_user_source", "user_id", "source_id"),
        Index(
            "idx_reading_target_user_lexical",
            "user_id",
            "learning_language",
            "kind",
            "lexical_key",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=lambda: str(uuid4())
    )
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    learning_language: Mapped[str] = learning_language_column()
    schedule_id: Mapped[int] = mapped_column(
        ForeignKey("review_schedules.id", ondelete="CASCADE"), nullable=False
    )
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    sentence_index: Mapped[int] = mapped_column(Integer, nullable=False)
    sentence_text: Mapped[str] = mapped_column(Text, nullable=False)
    material_status: Mapped[str] = mapped_column(
        Text, nullable=False, default="canonical", server_default=text("'canonical'")
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    lexical_key: Mapped[str] = mapped_column(
        Text, nullable=False, default="", server_default=text("''")
    )
    enrolled_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )

    @property
    def text(self) -> str:
        return self.sentence_text if self.kind == "sentence" else self.lexical_key


class ReadingReviewTargetOrigin(Base):
    """Immutable lineage to original records, not a second scheduling owner."""

    __tablename__ = "reading_review_target_origins"
    __table_args__ = (
        ForeignKeyConstraint(
            ["target_id", "user_id"],
            ["reading_review_targets.id", "reading_review_targets.user_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("user_id", "origin_key", name="uq_reading_target_origin"),
        Index("idx_reading_target_origin_target", "target_id"),
        CheckConstraint(
            "origin_kind IN ('sentence', 'reading')",
            name="ck_reading_target_origin_kind",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_id: Mapped[str] = mapped_column(String(36), nullable=False)
    origin_key: Mapped[str] = mapped_column(Text, nullable=False)
    origin_kind: Mapped[str] = mapped_column(Text, nullable=False)
    legacy_item_id: Mapped[int] = mapped_column(Integer, nullable=False)
    legacy_evidence_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    legacy_schedule_id: Mapped[int | None] = mapped_column(
        ForeignKey("review_schedules.id", ondelete="SET NULL"), nullable=True
    )
    migration_version: Mapped[str] = mapped_column(Text, nullable=False)
    history_disposition: Mapped[str] = mapped_column(Text, nullable=False)
    schedule_snapshot: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    resolution: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )


class ReadingReviewTargetAttempt(Base):
    __tablename__ = "reading_review_target_attempts"
    __table_args__ = (
        ForeignKeyConstraint(
            ["target_id", "user_id"],
            ["reading_review_targets.id", "reading_review_targets.user_id"],
            ondelete="CASCADE",
        ),
        UniqueConstraint("id", "user_id", name="uq_reading_target_attempt_account"),
        UniqueConstraint("target_id", "cycle", name="uq_reading_target_attempt_cycle"),
        UniqueConstraint("transition_id", name="uq_reading_target_attempt_transition"),
        Index("idx_reading_target_attempt_user", "user_id", "target_id"),
        CheckConstraint(
            "cycle >= 0 AND evidence_count >= 0",
            name="ck_reading_target_attempt_counts",
        ),
        CheckConstraint(
            "status IN ('open', 'completed')", name="ck_reading_target_attempt_status"
        ),
        CheckConstraint(
            "strongest_help IN ('none', 'hint', 'full_meaning', 'follow_up', 'still_unclear')",
            name="ck_reading_target_attempt_help",
        ),
        CheckConstraint(
            "(status = 'open' AND completed_at IS NULL AND transition_id IS NULL) OR "
            "(status = 'completed' AND completed_at IS NOT NULL AND transition_id IS NOT NULL)",
            name="ck_reading_target_attempt_completion",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_id: Mapped[str] = mapped_column(String(36), nullable=False)
    cycle: Mapped[int] = mapped_column(Integer, nullable=False)
    content_revision: Mapped[str] = mapped_column(Text, nullable=False)
    rating_mapper_version: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="open", server_default=text("'open'")
    )
    evidence_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    strongest_help: Mapped[str] = mapped_column(
        Text, nullable=False, default="none", server_default=text("'none'")
    )
    opened_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
    completed_at: Mapped[datetime | None] = mapped_column(AppDateTime(), nullable=True)
    transition_id: Mapped[int | None] = mapped_column(
        ForeignKey("review_transitions.id", ondelete="RESTRICT"), nullable=True
    )
    completed_response: Mapped[dict[str, Any] | None] = mapped_column(
        JSON, nullable=True
    )


class ReadingReviewTargetHelp(Base):
    __tablename__ = "reading_review_target_help"
    __table_args__ = (
        ForeignKeyConstraint(
            ["attempt_id", "user_id"],
            [
                "reading_review_target_attempts.id",
                "reading_review_target_attempts.user_id",
            ],
            ondelete="CASCADE",
        ),
        UniqueConstraint("attempt_id", "event_id", name="uq_reading_target_help_event"),
        UniqueConstraint(
            "attempt_id", "sequence", name="uq_reading_target_help_sequence"
        ),
        Index("idx_reading_target_help_user", "user_id", "attempt_id"),
        CheckConstraint("sequence > 0", name="ck_reading_target_help_sequence"),
        CheckConstraint(
            "kind IN ('hint', 'full_meaning', 'follow_up', 'still_unclear')",
            name="ck_reading_target_help_kind",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    attempt_id: Mapped[str] = mapped_column(String(36), nullable=False)
    event_id: Mapped[str] = mapped_column(String(36), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    observed_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
