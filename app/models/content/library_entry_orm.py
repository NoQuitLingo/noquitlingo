"""Account inclusion of a stable indexed item, separate from physical bytes."""

from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, Index, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.db.types import AppDateTime


class LibraryEntry(Base):
    __tablename__ = "library_entries"
    __table_args__ = (
        CheckConstraint(
            "status IN ('active', 'removed')", name="ck_library_entries_status"
        ),
        CheckConstraint(
            "(status = 'active' AND removed_at IS NULL) OR "
            "(status = 'removed' AND removed_at IS NOT NULL)",
            name="ck_library_entries_removal",
        ),
        Index("idx_library_entries_user_status", "user_id", "status", "updated_at"),
        Index("idx_library_entries_item_status", "source_item_id", "status"),
    )

    user_id: Mapped[str] = mapped_column(Text, primary_key=True)
    source_item_id: Mapped[int] = mapped_column(
        ForeignKey("source_items.id", ondelete="RESTRICT"), primary_key=True
    )
    status: Mapped[str] = mapped_column(
        Text, nullable=False, default="active", server_default="active"
    )
    removed_at: Mapped[datetime | None] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
    )
