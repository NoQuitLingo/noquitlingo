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


class ContentUploadAsset(Base):
    """Canonical managed bytes shared by one or more uploader claims."""

    __tablename__ = "content_upload_assets"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'validating', 'publishing', 'indexing', "
            "'ready', 'failed', 'removing', 'removed')",
            name="ck_content_upload_assets_status",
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
            "sha256",
            name="uq_content_upload_assets_sha256",
        ),
        UniqueConstraint(
            "storage_rel_path",
            name="uq_content_upload_assets_storage_path",
        ),
        Index(
            "idx_content_upload_assets_status_updated",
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
