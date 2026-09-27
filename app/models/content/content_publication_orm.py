"""Typed immutable content maps over shared managed bytes, not account grants."""

from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.db.types import AppDateTime, AppJSON


class ContentPublication(Base):
    __tablename__ = "content_publications"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('epub', 'pdf', 'comic', 'audiobook')",
            name="ck_content_publications_kind",
        ),
        CheckConstraint(
            "state IN ('prepared', 'active', 'retired')",
            name="ck_content_publications_state",
        ),
        CheckConstraint("format_version = 1", name="ck_content_publications_format"),
        CheckConstraint(
            "length(fingerprint) = 64 AND length(build_fingerprint) = 64",
            name="ck_content_publications_fingerprints",
        ),
        UniqueConstraint("operation_key", name="uq_content_publications_operation"),
        Index("idx_content_publications_item", "source_item_id", "state"),
        Index(
            "uq_content_publications_active_item",
            "source_item_id",
            unique=True,
            sqlite_where=text("state = 'active'"),
            postgresql_where=text("state = 'active'"),
        ),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    source_item_id: Mapped[int] = mapped_column(
        ForeignKey("source_items.id", ondelete="RESTRICT"), nullable=False
    )
    operation_key: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    revision: Mapped[str] = mapped_column(String(128), nullable=False)
    format_version: Mapped[int] = mapped_column(Integer, nullable=False)
    build_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )
    activated_at: Mapped[datetime | None] = mapped_column(AppDateTime, nullable=True)
    retired_at: Mapped[datetime | None] = mapped_column(AppDateTime, nullable=True)


class ContentPublicationResource(Base):
    __tablename__ = "content_publication_resources"
    __table_args__ = (
        CheckConstraint(
            "role IN ('source', 'render_input', 'canonical', 'member_map', 'resource_manifest', 'package', 'parse_report', 'chapter', 'image', 'cover', 'audio', 'subtitle')",
            name="ck_content_publication_resources_role",
        ),
        Index("idx_content_publication_resources_object", "object_id"),
    )

    publication_id: Mapped[str] = mapped_column(
        ForeignKey("content_publications.id", ondelete="RESTRICT"), primary_key=True
    )
    resource_key: Mapped[str] = mapped_column(String(160), primary_key=True)
    role: Mapped[str] = mapped_column(String(32), nullable=False)
    object_id: Mapped[str] = mapped_column(
        ForeignKey("managed_objects.id", ondelete="RESTRICT"), nullable=False
    )
    media_type: Mapped[str] = mapped_column(String(120), nullable=False)
    delivery_json: Mapped[dict] = mapped_column(AppJSON, nullable=False)


class ContentPublicationUnit(Base):
    __tablename__ = "content_publication_units"
    __table_args__ = (
        ForeignKeyConstraint(
            ["publication_id", "resource_key"],
            [
                "content_publication_resources.publication_id",
                "content_publication_resources.resource_key",
            ],
            ondelete="RESTRICT",
        ),
        UniqueConstraint(
            "publication_id", "unit_index", name="uq_content_publication_units_index"
        ),
        CheckConstraint("unit_index >= 0", name="ck_content_publication_units_index"),
        Index("idx_content_publication_units_source", "source_id"),
    )

    publication_id: Mapped[str] = mapped_column(
        ForeignKey("content_publications.id", ondelete="RESTRICT"), primary_key=True
    )
    # Historical IDs remain after a later index replaces its current unit rows.
    # Activation verifies these against the exact current SourceItemUnit rows.
    source_id: Mapped[str] = mapped_column(Text, primary_key=True)
    unit_index: Mapped[int] = mapped_column(Integer, nullable=False)
    resource_key: Mapped[str] = mapped_column(String(160), nullable=False)
