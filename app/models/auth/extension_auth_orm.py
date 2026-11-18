"""Single-use codes and independently revocable browser-extension sessions."""

from datetime import datetime

from sqlalchemy import ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime


class ExtensionAuthorizationCode(Base):
    __tablename__ = "extension_authorization_codes"

    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    request_id: Mapped[str] = mapped_column(String(32), unique=True, nullable=False)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"), index=True)
    token_version: Mapped[int] = mapped_column(Integer)
    client_id: Mapped[str] = mapped_column(String(80))
    redirect_uri: Mapped[str] = mapped_column(String(512))
    code_challenge: Mapped[str] = mapped_column(String(43))
    expires_at: Mapped[datetime] = mapped_column(AppDateTime, index=True)
    consumed_at: Mapped[datetime | None] = mapped_column(AppDateTime)


class ExtensionSession(Base):
    __tablename__ = "extension_sessions"

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id"), index=True)
    token_version: Mapped[int] = mapped_column(Integer)
    client_id: Mapped[str] = mapped_column(String(80))
    redirect_uri: Mapped[str] = mapped_column(String(512))
    refresh_digest: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(AppDateTime)
    expires_at: Mapped[datetime] = mapped_column(AppDateTime, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(AppDateTime)
