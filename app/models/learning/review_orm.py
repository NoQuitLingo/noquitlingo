from datetime import datetime
from typing import List

from sqlalchemy import ForeignKey, Index, Integer, JSON, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.db import Base
from app.db.types import AppDateTime
from app.db.learning_language import learning_language_check, learning_language_column
from app.models.learning.review_scheduling_orm import ReviewSchedule


class SentenceReviewItem(Base):
    """Sentence identity and enrollment evidence owned by SentenceReview."""

    __tablename__ = "sentence_review_items"
    __table_args__ = (
        learning_language_check(),
        Index("idx_sentence_review_user_enrolled", "user_id", "enrolled_at"),
        Index("idx_sentence_review_source", "source_id", "sentence_index"),
        UniqueConstraint(
            "user_id",
            "source_id",
            "sentence_index",
            name="uq_sentence_review_user_source_sentence",
        ),
        UniqueConstraint("schedule_id", name="uq_sentence_review_schedule"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    schedule_id: Mapped[int] = mapped_column(
        ForeignKey("review_schedules.id", ondelete="CASCADE"),
        nullable=False,
    )
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    learning_language: Mapped[str] = learning_language_column()
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    sentence_index: Mapped[int] = mapped_column(Integer, nullable=False)
    sentence_text: Mapped[str] = mapped_column(Text, nullable=False)
    highlighted_items: Mapped[List[str]] = mapped_column(
        JSON,
        nullable=False,
        default=list,
    )
    difficulty_type: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        default="vocabulary",
    )
    enrollment_reasons: Mapped[List[str]] = mapped_column(
        JSON,
        nullable=False,
        default=lambda: ["legacy"],
    )
    enrolled_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)

    schedule: Mapped[ReviewSchedule] = relationship(lazy="joined")
