from datetime import datetime
from typing import Any, Dict, Optional

from sqlalchemy import (
    JSON,
    Boolean,
    ForeignKey,
    Index,
    Integer,
    String,
    TIMESTAMP,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.core.db import Base


class SourceDefinition(Base):
    """Installed source definition metadata and manifest snapshot."""

    __tablename__ = "source_definitions"
    __table_args__ = (
        Index("idx_source_definitions_id", "source_definition_id", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_definition_id: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    api_version: Mapped[str] = mapped_column(Text, default="v1")
    manifest_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    is_official: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, server_default=func.now(), onupdate=func.now()
    )


class SourceDefinitionRelease(Base):
    """Installed source definition release metadata."""

    __tablename__ = "source_definition_releases"
    __table_args__ = (
        UniqueConstraint(
            "source_definition_id",
            "version",
            name="uq_source_definition_release_id_version",
        ),
        Index(
            "idx_source_definition_releases_id_version",
            "source_definition_id",
            "version",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_definition_ref_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("source_definitions.id", ondelete="SET NULL"), nullable=True
    )
    source_definition_id: Mapped[str] = mapped_column(Text, nullable=False)
    version: Mapped[str] = mapped_column(Text, nullable=False)
    distribution: Mapped[str] = mapped_column(Text, default="manifest-only")
    manifest_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    package_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    checksum_sha256: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    signature: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    published_at: Mapped[Optional[datetime]] = mapped_column(TIMESTAMP, nullable=True)
    is_revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    release_meta_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)


class SourceSubscription(Base):
    """User-scoped source subscription bound to a source definition."""

    __tablename__ = "source_subscriptions"
    __table_args__ = (
        Index("idx_source_subscriptions_user_updated", "user_id", "updated_at"),
        Index("idx_source_subscriptions_user_status", "user_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_definition_id: Mapped[str] = mapped_column(Text, nullable=False)
    definition_version: Mapped[str] = mapped_column(Text, nullable=False)
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    config_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, default="draft")
    health_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    sync_policy_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, server_default=func.now(), onupdate=func.now()
    )


class SourceSubscriptionSyncState(Base):
    """Per-subscription latest sync/result state."""

    __tablename__ = "source_subscription_sync_states"
    __table_args__ = (
        UniqueConstraint("subscription_id", name="uq_source_sync_state_subscription"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    subscription_id: Mapped[str] = mapped_column(
        ForeignKey("source_subscriptions.id", ondelete="CASCADE"), nullable=False
    )
    last_sync_at: Mapped[Optional[datetime]] = mapped_column(TIMESTAMP, nullable=True)
    last_success_at: Mapped[Optional[datetime]] = mapped_column(
        TIMESTAMP, nullable=True
    )
    last_error_code: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    stats_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)


class UserSourceRegistry(Base):
    """User-defined source registry endpoints used to discover subscribable sources."""

    __tablename__ = "user_source_registries"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "registry_url",
            name="uq_user_source_registry_user_url",
        ),
        Index("idx_user_source_registries_user_updated", "user_id", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    registry_url: Mapped[str] = mapped_column(Text, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, server_default=func.now(), onupdate=func.now()
    )
