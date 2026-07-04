from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from sqlalchemy import Index, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.datetime_utils import utc_now
from app.core.db import Base
from app.db.types import AppDateTime, AppJSON


class DesktopLocalMutation(Base):
    __tablename__ = "desktop_local_mutations"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "client_mutation_id",
            name="uq_desktop_local_mutations_user_client",
        ),
        Index(
            "ix_desktop_local_mutations_user_state",
            "user_id",
            "sync_state",
            "created_at",
        ),
        Index(
            "ix_desktop_local_mutations_user_class",
            "user_id",
            "mutation_class",
            "created_at",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(String(128), nullable=False)
    client_mutation_id: Mapped[str] = mapped_column(String(128), nullable=False)
    mutation_class: Mapped[str] = mapped_column(String(64), nullable=False)
    domain: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(64), nullable=False)
    operation: Mapped[str] = mapped_column(String(64), nullable=False)
    entity_id: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
    payload_json: Mapped[dict[str, Any]] = mapped_column(AppJSON, default=dict)
    base_version: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    merge_rule: Mapped[str] = mapped_column(String(128), nullable=False)
    upload_policy: Mapped[str] = mapped_column(String(64), nullable=False)
    sync_state: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")
    conflict_json: Mapped[Optional[dict[str, Any]]] = mapped_column(AppJSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        default=utc_now,
        onupdate=utc_now,
    )
