"""Internal file publication journal and liveness, never a public access grant."""

from datetime import datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.db.types import AppDateTime, AppJSON


class ManagedObject(Base):
    __tablename__ = "managed_objects"
    __table_args__ = (
        CheckConstraint(
            "backend IN ('local', 's3')", name="ck_managed_objects_backend"
        ),
        CheckConstraint(
            "state IN ('pending', 'ready', 'failed', 'retired', 'deleting', 'deleted')",
            name="ck_managed_objects_state",
        ),
        CheckConstraint(
            "size_bytes >= 0 AND length(sha256) = 64",
            name="ck_managed_objects_identity",
        ),
        UniqueConstraint("dedupe_key", name="uq_managed_objects_dedupe"),
        Index("idx_managed_objects_retirement", "state", "retire_after"),
    )

    id: Mapped[str] = mapped_column(
        String(32), primary_key=True, default=lambda: uuid4().hex
    )
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # Only a pending/usable object owns the byte-dedup claim. Keep failed/deleted
    # receipts and operation evidence rather than reusing their immutable key.
    dedupe_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    backend: Mapped[str] = mapped_column(String(16), nullable=False)
    intent_json: Mapped[dict[str, Any]] = mapped_column(AppJSON, nullable=False)
    receipt_json: Mapped[dict[str, Any] | None] = mapped_column(AppJSON, nullable=True)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    error_code: Mapped[str | None] = mapped_column(String(80), nullable=True)
    retire_after: Mapped[datetime | None] = mapped_column(AppDateTime, nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
    )


class ManagedObjectPublication(Base):
    """One domain operation/component; repeated calls cannot initiate another PUT."""

    __tablename__ = "managed_object_publications"
    __table_args__ = (
        CheckConstraint(
            "state IN ('pending', 'ready', 'failed', 'released')",
            name="ck_managed_object_publications_state",
        ),
        Index("idx_managed_object_publications_object", "object_id", "state"),
    )

    operation_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    object_id: Mapped[str] = mapped_column(
        ForeignKey("managed_objects.id", ondelete="RESTRICT"), nullable=False
    )
    content_type: Mapped[str] = mapped_column(String(120), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
    )


class ManagedObjectReference(Base):
    """Domain-owned liveness link, committed with its typed domain publication.

    Account admission remains in the owning domain. Owner types are deliberately
    finite; this is not a generic public file/reference service.
    """

    __tablename__ = "managed_object_references"
    __table_args__ = (
        CheckConstraint(
            "owner_kind IN ('content_publication', 'user_avatar', 'podcast_review_audio', 'generated_image')",
            name="ck_managed_object_references_owner",
        ),
        Index("idx_managed_object_references_object", "object_id"),
    )

    owner_kind: Mapped[str] = mapped_column(String(32), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(120), primary_key=True)
    role: Mapped[str] = mapped_column(String(120), primary_key=True)
    object_id: Mapped[str] = mapped_column(
        ForeignKey("managed_objects.id", ondelete="RESTRICT"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )
