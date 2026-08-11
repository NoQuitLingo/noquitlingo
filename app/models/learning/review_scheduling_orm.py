from __future__ import annotations

from datetime import datetime

from sqlalchemy import CheckConstraint, Float, ForeignKey, Index, Integer, Text, text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func

from app.core.db import Base
from app.db.types import AppDateTime


class ReviewSchedule(Base):
    __tablename__ = "review_schedules"
    __table_args__ = (
        CheckConstraint(
            "status IN ('active', 'paused')",
            name="ck_review_schedules_status",
        ),
        CheckConstraint(
            "fsrs_state IN ('learning', 'review', 'relearning')",
            name="ck_review_schedules_fsrs_state",
        ),
        Index("idx_review_schedules_status_due", "status", "due_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    status: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        default="active",
        server_default=text("'active'"),
    )
    due_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    last_review_at: Mapped[datetime | None] = mapped_column(
        AppDateTime(), nullable=True
    )
    fsrs_state: Mapped[str] = mapped_column(Text, nullable=False)
    fsrs_step: Mapped[int | None] = mapped_column(Integer, nullable=True)
    fsrs_stability: Mapped[float | None] = mapped_column(Float, nullable=True)
    fsrs_difficulty: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime(), nullable=False, server_default=func.now(), onupdate=func.now()
    )

    transitions: Mapped[list["ReviewTransition"]] = relationship(
        back_populates="schedule",
        cascade="all, delete-orphan",
    )


class ReviewTransition(Base):
    __tablename__ = "review_transitions"
    __table_args__ = (
        CheckConstraint(
            "rating IN ('Again', 'Hard', 'Good', 'Easy')",
            name="ck_review_transitions_rating",
        ),
        Index(
            "idx_review_transitions_schedule_history",
            "schedule_id",
            "answered_at",
            "id",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    schedule_id: Mapped[int] = mapped_column(
        ForeignKey("review_schedules.id", ondelete="CASCADE"),
        nullable=False,
    )
    rating: Mapped[str] = mapped_column(Text, nullable=False)
    answered_at: Mapped[datetime] = mapped_column(AppDateTime(), nullable=False)
    rating_mapper_version: Mapped[str] = mapped_column(Text, nullable=False)
    scheduler_version: Mapped[str] = mapped_column(Text, nullable=False)
    corrected_at: Mapped[datetime | None] = mapped_column(AppDateTime(), nullable=True)

    schedule: Mapped[ReviewSchedule] = relationship(back_populates="transitions")
