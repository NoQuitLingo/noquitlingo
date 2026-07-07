from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.datetime_utils import utc_now
from app.core.db import Base
from app.db.types import AppDateTime, AppJSON


class UserPreference(Base):
    __tablename__ = "user_preferences"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "namespace",
            name="uq_user_preferences_user_namespace",
        ),
        Index("ix_user_preferences_user_namespace", "user_id", "namespace"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(String(128), nullable=False)
    namespace: Mapped[str] = mapped_column(String(64), nullable=False, default="default")
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    preferences_json: Mapped[dict[str, Any]] = mapped_column(AppJSON, default=dict)
    field_updated_at_json: Mapped[dict[str, str]] = mapped_column(AppJSON, default=dict)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        default=utc_now,
        onupdate=utc_now,
    )
