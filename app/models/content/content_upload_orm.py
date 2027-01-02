from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING
from uuid import uuid4

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.datetime_utils import utc_now
from app.core.db import Base
from app.db.types import AppDateTime

if TYPE_CHECKING:
    from app.models.content.content_orm import SourceItem


CONTENT_UPLOAD_ASSET_STATUSES = (
    "queued",
    "validating",
    "publishing",
    "indexing",
    "ready",
    "failed",
    "removing",
    "removed",
)
CONTENT_UPLOAD_KINDS = ("reading", "audiobook", "comic")
CONTENT_UPLOAD_SESSION_STATUSES = (
    "receiving",
    "finalizing",
    "linked",
    "failed",
    "canceled",
    "expired",
)
CONTENT_UPLOAD_INPUT_KINDS = ("file", "zip", "folder")


class ContentUploadAsset(Base):
    """Canonical domain/package identity, separate from globally shared bytes."""

    __tablename__ = "content_upload_assets"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'validating', 'publishing', 'indexing', "
            "'ready', 'failed', 'removing', 'removed')",
            name="ck_content_upload_assets_status",
        ),
        CheckConstraint(
            "content_kind IN ('reading', 'audiobook', 'comic')",
            name="ck_content_upload_assets_content_kind",
        ),
        CheckConstraint(
            "length(sha256) = 64",
            name="ck_content_upload_assets_sha256_length",
        ),
        CheckConstraint(
            "size_bytes > 0",
            name="ck_content_upload_assets_positive_size",
        ),
        UniqueConstraint(
            "content_kind",
            "format",
            "sha256",
            name="uq_content_upload_assets_domain_fingerprint",
        ),
        UniqueConstraint(
            "storage_rel_path",
            name="uq_content_upload_assets_storage_path",
        ),
        Index(
            "uq_content_upload_assets_processing_id",
            "processing_id",
            unique=True,
        ),
        Index(
            "idx_content_upload_assets_status_updated",
            "status",
            "updated_at",
        ),
        Index(
            "idx_content_upload_assets_kind_status_updated",
            "content_kind",
            "status",
            "updated_at",
        ),
        Index(
            "idx_content_upload_assets_source_item",
            "source_item_id",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=lambda: str(uuid4())
    )
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    content_kind: Mapped[str] = mapped_column(
        String(16), nullable=False, default="reading", server_default="reading"
    )
    format: Mapped[str] = mapped_column(String(32), nullable=False)
    media_type: Mapped[str] = mapped_column(String(120), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="queued", server_default="queued"
    )
    storage_rel_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    public_title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    source_item_id: Mapped[int | None] = mapped_column(
        ForeignKey("source_items.id", ondelete="SET NULL"), nullable=True
    )
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    error_retryable: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    # An explicit new intake owns its staging/components. Late work from an old
    # generation must not update or delete the new generation's preparation.
    processing_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    processing_started_at: Mapped[datetime | None] = mapped_column(
        AppDateTime, nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
    )

    source_item: Mapped["SourceItem | None"] = relationship("SourceItem")
    claims: Mapped[list["ContentUploadClaim"]] = relationship(
        "ContentUploadClaim",
        back_populates="asset",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class ContentUploadClaim(Base):
    """Private uploader attribution for one canonical managed asset."""

    __tablename__ = "content_upload_claims"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "asset_id",
            name="uq_content_upload_claims_user_asset",
        ),
        Index(
            "idx_content_upload_claims_user_created",
            "user_id",
            "created_at",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=lambda: str(uuid4())
    )
    asset_id: Mapped[str] = mapped_column(
        ForeignKey("content_upload_assets.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    original_filename: Mapped[str] = mapped_column(String(260), nullable=False)
    # UTC YYYYMM. Count one canonical asset per account, never a worker retry.
    quota_pending_month: Mapped[int | None] = mapped_column(Integer)
    quota_used_month: Mapped[int | None] = mapped_column(Integer)
    # Set only by a newly server-received intake; atomically consumed on inclusion.
    # Retained claim history alone never revives a removed Library Entry.
    inclusion_pending: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
    )

    asset: Mapped[ContentUploadAsset] = relationship(
        "ContentUploadAsset", back_populates="claims"
    )


class ContentUploadSession(Base):
    """Durable owner-scoped intake state before a canonical asset is known."""

    __tablename__ = "content_upload_sessions"
    __table_args__ = (
        CheckConstraint(
            "content_kind IN ('reading', 'audiobook', 'comic')",
            name="ck_content_upload_sessions_content_kind",
        ),
        CheckConstraint(
            "input_kind IN ('file', 'zip', 'folder')",
            name="ck_content_upload_sessions_input_kind",
        ),
        CheckConstraint(
            "status IN ('receiving', 'finalizing', 'linked', 'failed', "
            "'canceled', 'expired')",
            name="ck_content_upload_sessions_status",
        ),
        CheckConstraint(
            "total_size_bytes > 0",
            name="ck_content_upload_sessions_positive_total_size",
        ),
        CheckConstraint(
            "received_size_bytes >= 0 AND received_size_bytes <= total_size_bytes",
            name="ck_content_upload_sessions_received_size",
        ),
        CheckConstraint(
            "file_count > 0",
            name="ck_content_upload_sessions_positive_file_count",
        ),
        Index(
            "idx_content_upload_sessions_user_status_updated",
            "user_id",
            "status",
            "updated_at",
        ),
        Index(
            "idx_content_upload_sessions_status_expires",
            "status",
            "expires_at",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=lambda: str(uuid4())
    )
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    content_kind: Mapped[str] = mapped_column(String(16), nullable=False)
    input_kind: Mapped[str] = mapped_column(String(16), nullable=False)
    original_name: Mapped[str] = mapped_column(String(260), nullable=False)
    status: Mapped[str] = mapped_column(
        String(20), nullable=False, default="receiving", server_default="receiving"
    )
    # Preserve the admitted period and expansion limit through restart/recovery.
    quota_month: Mapped[int | None] = mapped_column(Integer)
    quota_max_bytes: Mapped[int | None] = mapped_column(BigInteger)
    total_size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    received_size_bytes: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    file_count: Mapped[int] = mapped_column(BigInteger, nullable=False)
    claim_id: Mapped[str | None] = mapped_column(
        ForeignKey("content_upload_claims.id", ondelete="SET NULL"), nullable=True
    )
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    error_retryable: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    expires_at: Mapped[datetime] = mapped_column(AppDateTime, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
    )

    claim: Mapped[ContentUploadClaim | None] = relationship("ContentUploadClaim")
    files: Mapped[list["ContentUploadSessionFile"]] = relationship(
        "ContentUploadSessionFile",
        back_populates="session",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="ContentUploadSessionFile.ordinal",
    )


class ContentUploadSessionFile(Base):
    """One client-selected file inside a resumable logical upload session."""

    __tablename__ = "content_upload_session_files"
    __table_args__ = (
        CheckConstraint(
            "ordinal >= 0",
            name="ck_content_upload_session_files_nonnegative_ordinal",
        ),
        CheckConstraint(
            "size_bytes >= 0",
            name="ck_content_upload_session_files_nonnegative_size",
        ),
        CheckConstraint(
            "received_size_bytes >= 0 AND received_size_bytes <= size_bytes",
            name="ck_content_upload_session_files_received_size",
        ),
        UniqueConstraint(
            "session_id",
            "ordinal",
            name="uq_content_upload_session_files_session_ordinal",
        ),
        UniqueConstraint(
            "session_id",
            "relative_path",
            name="uq_content_upload_session_files_session_path",
        ),
        Index(
            "idx_content_upload_session_files_session",
            "session_id",
        ),
    )

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=lambda: str(uuid4())
    )
    session_id: Mapped[str] = mapped_column(
        ForeignKey("content_upload_sessions.id", ondelete="CASCADE"), nullable=False
    )
    ordinal: Mapped[int] = mapped_column(BigInteger, nullable=False)
    relative_path: Mapped[str] = mapped_column(String(1024), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    received_size_bytes: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
    )

    session: Mapped[ContentUploadSession] = relationship(
        "ContentUploadSession", back_populates="files"
    )
