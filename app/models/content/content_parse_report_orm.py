"""Cold EPUB diagnostics, separate from library and immutable content reads."""

from datetime import datetime

from sqlalchemy import ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime, AppJSON


class ContentParseReport(Base):
    __tablename__ = "content_parse_reports"
    __table_args__ = (
        Index("idx_content_parse_reports_item", "source_item_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    source_item_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("source_items.id", ondelete="CASCADE"), nullable=False
    )
    operation_key: Mapped[str] = mapped_column(Text, nullable=False)
    document_revision: Mapped[str | None] = mapped_column(Text, nullable=True)
    report_json: Mapped[dict] = mapped_column(AppJSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, nullable=False)
