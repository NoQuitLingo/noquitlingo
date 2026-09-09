from datetime import datetime
from typing import Optional
import uuid

from sqlalchemy import CheckConstraint, Index, Integer, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime
from app.core.datetime_utils import utc_now


class AudiobookTranscriptionJob(Base):
    """Task state only; generated subtitles remain owned content files."""

    __tablename__ = "audiobook_transcription_jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'completed', 'failed')",
            name="ck_atj_status",
        ),
        Index("idx_atj_resource_created", "resource_key", "created_at"),
        Index("idx_atj_status_updated", "status", "updated_at"),
        # M4B chapters can address the same underlying audio/SRT. Serialize by
        # physical resource identity, not by user or visible chapter index.
        Index(
            "uq_atj_active_resource",
            "resource_key",
            unique=True,
            postgresql_where=text("status IN ('queued', 'running')"),
            sqlite_where=text("status IN ('queued', 'running')"),
        ),
    )

    id: Mapped[str] = mapped_column(
        Text, primary_key=True, default=lambda: uuid.uuid4().hex
    )
    user_id: Mapped[str] = mapped_column(Text)
    book_id: Mapped[str] = mapped_column(Text)
    track_index: Mapped[int] = mapped_column(Integer)
    resource_key: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(20), default="queued")
    error_code: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    completed_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
