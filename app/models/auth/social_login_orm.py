from datetime import datetime

from sqlalchemy import ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime


class SocialLoginAttempt(Base):
    """A short-lived handoff; the client verifier is never stored or put in a URL."""

    __tablename__ = "social_login_attempts"

    id: Mapped[str] = mapped_column(String(43), primary_key=True)
    provider: Mapped[str] = mapped_column(String(6))
    channel: Mapped[str] = mapped_column(String(7))
    # Null bindings are pre-upgrade attempts and cannot be claimed on either surface.
    surface: Mapped[str | None] = mapped_column(String(6))
    flow: Mapped[str | None] = mapped_column(String(12))
    client_id: Mapped[str | None] = mapped_column(Text)
    redirect_uri: Mapped[str | None] = mapped_column(Text)
    nonce: Mapped[str] = mapped_column(String(43))
    challenge: Mapped[str] = mapped_column(String(64))
    terms_version: Mapped[str | None] = mapped_column(String(32))
    invitation_digest: Mapped[str | None] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(AppDateTime, index=True)
    # With a recorded receipt, an empty envelope means cancel; null means an upstream error.
    callback_code: Mapped[str | None] = mapped_column(Text)
    callback_digest: Mapped[str | None] = mapped_column(String(64))


class SocialIdentity(Base):
    """Stable upstream issuer/subject binding, not a match on email."""

    __tablename__ = "social_identities"
    __table_args__ = (UniqueConstraint("user_id", "provider"),)

    provider: Mapped[str] = mapped_column(String(6), primary_key=True)
    subject: Mapped[str] = mapped_column(String(255), primary_key=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    # Only Apple, and only for revocation. The encrypted map is keyed by client ID.
    revocation_tokens: Mapped[str | None] = mapped_column(Text)
