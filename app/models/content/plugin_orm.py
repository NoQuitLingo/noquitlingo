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


class PluginDefinition(Base):
    """Installed plugin metadata and manifest snapshot."""

    __tablename__ = "plugin_definitions"
    __table_args__ = (Index("idx_plugin_definitions_key", "plugin_key", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    plugin_key: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    api_version: Mapped[str] = mapped_column(Text, default="v1")
    manifest_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    is_official: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, server_default=func.now(), onupdate=func.now()
    )


class PluginRelease(Base):
    """Installed plugin release metadata."""

    __tablename__ = "plugin_releases"
    __table_args__ = (
        UniqueConstraint("plugin_key", "version", name="uq_plugin_release_key_version"),
        Index("idx_plugin_releases_key_version", "plugin_key", "version"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    plugin_definition_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("plugin_definitions.id", ondelete="SET NULL"), nullable=True
    )
    plugin_key: Mapped[str] = mapped_column(Text, nullable=False)
    version: Mapped[str] = mapped_column(Text, nullable=False)
    distribution: Mapped[str] = mapped_column(Text, default="manifest-only")
    manifest_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    package_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    checksum_sha256: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    signature: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    published_at: Mapped[Optional[datetime]] = mapped_column(TIMESTAMP, nullable=True)
    is_revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    release_meta_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)


class SourceInstance(Base):
    """User-scoped source instance created from an installed plugin."""

    __tablename__ = "source_instances"
    __table_args__ = (
        Index("idx_source_instances_user_updated", "user_id", "updated_at"),
        Index("idx_source_instances_user_status", "user_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    plugin_key: Mapped[str] = mapped_column(Text, nullable=False)
    plugin_version_pinned: Mapped[str] = mapped_column(Text, nullable=False)
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    config_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, default="draft")
    health_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    sync_policy_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(TIMESTAMP, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP, server_default=func.now(), onupdate=func.now()
    )


class SourceSyncState(Base):
    """Per-source latest sync/result state."""

    __tablename__ = "source_sync_states"
    __table_args__ = (
        UniqueConstraint("source_instance_id", name="uq_source_sync_state_source"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_instance_id: Mapped[str] = mapped_column(
        ForeignKey("source_instances.id", ondelete="CASCADE"), nullable=False
    )
    last_sync_at: Mapped[Optional[datetime]] = mapped_column(TIMESTAMP, nullable=True)
    last_success_at: Mapped[Optional[datetime]] = mapped_column(
        TIMESTAMP, nullable=True
    )
    last_error_code: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    stats_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
