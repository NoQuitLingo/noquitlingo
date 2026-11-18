"""Exact activity receipts and short-lived, internally consistent sync snapshots."""

from datetime import date, datetime
from typing import Any
from sqlalchemy import Date, ForeignKey, Index, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from app.core.db import Base
from app.db.types import AppDateTime


class ContentActivityReceipt(Base):
    __tablename__ = "content_activity_receipts"
    __table_args__ = (
        Index("idx_activity_receipts_owner_date", "user_id", "local_date", "event_id"),
    )
    user_id: Mapped[str] = mapped_column(Text, primary_key=True)
    event_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    local_date: Mapped[date] = mapped_column(Date, nullable=False)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, nullable=False)


class PerformanceSnapshot(Base):
    __tablename__ = "performance_snapshots"
    __table_args__ = (
        Index("idx_performance_snapshots_owner_expiry", "user_id", "expires_at"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(AppDateTime, nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)


class PerformanceSnapshotEvent(Base):
    __tablename__ = "performance_snapshot_events"
    snapshot_id: Mapped[str] = mapped_column(
        ForeignKey("performance_snapshots.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    event_id: Mapped[str] = mapped_column(String(200), nullable=False)


class PerformanceSnapshotFeed(Base):
    __tablename__ = "performance_snapshot_feeds"
    snapshot_id: Mapped[str] = mapped_column(
        ForeignKey("performance_snapshots.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
