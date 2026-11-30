from datetime import datetime
from typing import Optional
from sqlalchemy import String, Integer, Boolean, CheckConstraint, ForeignKey, Index
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func
from app.core.db import Base
from app.db.types import AppDateTime


class User(Base):
    """
    User account for authentication.
    Designed with future public deployment in mind.
    """

    __tablename__ = "users"
    __table_args__ = (
        Index("idx_users_email", "email", unique=True),
        Index("idx_users_username", "username"),
        CheckConstraint(
            "avatar_object_id IS NULL OR avatar_key IS NOT NULL",
            name="ck_users_avatar_object_requires_key",
        ),
        CheckConstraint(
            "(terms_version IS NULL) = (terms_accepted_at IS NULL)",
            name="ck_users_terms_acceptance_pair",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    username: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    avatar_key: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    avatar_object_id: Mapped[Optional[str]] = mapped_column(
        String(32),
        ForeignKey(
            "managed_objects.id", name="fk_users_avatar_object", ondelete="RESTRICT"
        ),
        nullable=True,
    )

    # Role and permissions
    role: Mapped[str] = mapped_column(String(20), default="user")  # user, admin

    # Account status
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_verified: Mapped[bool] = mapped_column(Boolean, default=False)  # Email verified

    # A single bounded email challenge per account; never persist plaintext codes.
    email_verification_nonce: Mapped[Optional[str]] = mapped_column(
        String(32), nullable=True
    )
    email_verification_digest: Mapped[Optional[str]] = mapped_column(
        String(64), nullable=True
    )
    email_verification_expires_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    email_verification_attempts: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False
    )
    email_verification_last_sent_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    email_verification_window_started_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    email_verification_send_count: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False
    )

    # Backoff survives a new code, the hourly send-window reset and restarts.
    email_verification_send_attempts: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False
    )
    email_verification_failures: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False
    )
    email_verification_retry_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )

    # Security tracking
    token_version: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False
    )
    failed_login_attempts: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)

    # These are only set when the user creates an account under displayed terms.
    terms_version: Mapped[str | None] = mapped_column(String(32))
    terms_accepted_at: Mapped[datetime | None] = mapped_column(AppDateTime)

    # Timestamps
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )
    last_login_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )

    # Soft delete
    deleted_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)

    @property
    def passwordless_provider(self):
        if self.hashed_password == "!social:google":
            return "google"
        if self.hashed_password == "!social:apple":
            return "apple"
        return None

    @property
    def user_id_str(self) -> str:
        """Return string user_id for compatibility with existing code."""
        return str(self.id)

    @property
    def avatar_url(self) -> Optional[str]:
        if not self.avatar_key:
            return None
        return f"/api/auth/avatars/{self.avatar_key}"


class AuthRetryLimit(Base):
    """Short-lived HMAC-keyed abuse buckets; no raw IPs, emails or credentials."""

    __tablename__ = "auth_retry_limits"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    failures: Mapped[int] = mapped_column(Integer, server_default="0", nullable=False)
    retry_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    window_started_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    window_count: Mapped[int] = mapped_column(
        Integer, server_default="0", nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, index=True
    )
