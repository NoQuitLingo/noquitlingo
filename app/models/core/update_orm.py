"""Immutable releases. A withdrawal is permanent, including for publisher retries."""

from datetime import datetime

from sqlalchemy import JSON, Integer, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime


class UpdateRelease(Base):
    __tablename__ = "update_releases"
    __table_args__ = (
        UniqueConstraint("platform", "build", name="uq_update_platform_build"),
    )

    tag: Mapped[str] = mapped_column(String(96), primary_key=True)
    platform: Mapped[str] = mapped_column(String(16))
    channel: Mapped[str] = mapped_column(String(16))
    build: Mapped[int | None] = mapped_column(Integer)
    manifest: Mapped[dict] = mapped_column(JSON)
    mirror: Mapped[str] = mapped_column(String(64))
    activated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now()
    )
    withdrawn_at: Mapped[datetime | None] = mapped_column(AppDateTime)
