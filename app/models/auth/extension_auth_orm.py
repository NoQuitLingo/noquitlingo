"""Short-lived mobile pairing and independently revocable browser sessions."""

from datetime import datetime

from sqlalchemy import Boolean, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime


class ExtensionPairingRequest(Base):
    __tablename__ = "extension_pairing_requests"

    secret_digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    code_digest: Mapped[str] = mapped_column(String(64), unique=True)
    client_id: Mapped[str] = mapped_column(String(80))
    extension_id: Mapped[str] = mapped_column(String(32))
    expires_at: Mapped[datetime] = mapped_column(AppDateTime, index=True)

    # Inspection binds the request to one account generation. A decision spends
    # the approval token; a confirmed claim consumes the entire row.
    user_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("users.id"), index=True
    )
    token_version: Mapped[int | None] = mapped_column(Integer)
    approval_digest: Mapped[str | None] = mapped_column(String(64), unique=True)
    approved: Mapped[bool | None] = mapped_column(Boolean)


class ExtensionSession(Base):
    __tablename__ = "extension_sessions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"), index=True)
    token_version: Mapped[int] = mapped_column(Integer)
    client_id: Mapped[str] = mapped_column(String(80))
    extension_id: Mapped[str] = mapped_column(String(32))
    refresh_digest: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(AppDateTime)
    expires_at: Mapped[datetime] = mapped_column(AppDateTime, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(AppDateTime)
