from datetime import datetime
from typing import Optional
import uuid

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime
from app.core.datetime_utils import utc_now


class AudiobookFeed(Base):
    """Backend-owned RSS audiobook edition and refresh authority."""

    __tablename__ = "audiobook_feeds"
    __table_args__ = (
        UniqueConstraint("source_item_id", name="uq_audiobook_feeds_source_item"),
        Index("idx_audiobook_feeds_next_refresh", "next_refresh_at", "id"),
        Index("idx_audiobook_feeds_refresh_lease", "refresh_lease_expires_at"),
        CheckConstraint(
            "status IN ('active', 'unavailable')",
            name="ck_audiobook_feeds_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_item_id: Mapped[int] = mapped_column(
        ForeignKey("source_items.id", ondelete="CASCADE"), nullable=False
    )
    canonical_url: Mapped[str] = mapped_column(Text, nullable=False)
    canonical_identity: Mapped[str] = mapped_column(Text, nullable=False)
    request_url: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    feed_revision: Mapped[str] = mapped_column(String(64), nullable=False)
    etag: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    last_modified: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)
    refresh_generation: Mapped[int] = mapped_column(Integer, default=1)
    refresh_lease_token: Mapped[Optional[str]] = mapped_column(
        String(64), nullable=True
    )
    refresh_lease_expires_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    next_refresh_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    last_checked_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    last_success_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    last_failure_code: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="active")
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)


class AudiobookFeedAlias(Base):
    """A validated request or redirect identity for one RSS edition."""

    __tablename__ = "audiobook_feed_aliases"
    __table_args__ = (
        UniqueConstraint("alias_identity", name="uq_audiobook_feed_aliases_identity"),
        Index("idx_audiobook_feed_aliases_feed", "feed_id"),
        CheckConstraint(
            "alias_kind IN ('requested', 'redirect_final', 'canonical', 'historical')",
            name="ck_audiobook_feed_aliases_kind",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    feed_id: Mapped[int] = mapped_column(
        ForeignKey("audiobook_feeds.id", ondelete="CASCADE"), nullable=False
    )
    alias_url: Mapped[str] = mapped_column(Text, nullable=False)
    alias_identity: Mapped[str] = mapped_column(Text, nullable=False)
    alias_kind: Mapped[str] = mapped_column(String(24), nullable=False)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)


class AudiobookSubscription(Base):
    """Private user membership in a shared RSS audiobook edition."""

    __tablename__ = "audiobook_subscriptions"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "feed_id", name="uq_audiobook_subscriptions_user_feed"
        ),
        Index("idx_audiobook_subscriptions_user_created", "user_id", "created_at"),
        Index("idx_audiobook_subscriptions_feed", "feed_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    feed_id: Mapped[int] = mapped_column(
        ForeignKey("audiobook_feeds.id", ondelete="CASCADE"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)


class AudiobookAudioAsset(Base):
    """Immutable, verified RSS chapter bytes owned by the backend cache."""

    __tablename__ = "audiobook_audio_assets"
    __table_args__ = (
        CheckConstraint(
            "status IN ('preparing', 'ready', 'failed')",
            name="ck_audiobook_audio_assets_status",
        ),
        Index(
            "uq_audiobook_audio_assets_active_source",
            "book_id",
            "track_id",
            "source_revision",
            unique=True,
            postgresql_where=text("status = 'preparing'"),
            sqlite_where=text("status = 'preparing'"),
        ),
        Index(
            "uq_audiobook_audio_assets_exact_revision",
            "book_id",
            "track_id",
            "media_revision",
            unique=True,
            postgresql_where=text("status = 'ready' AND media_revision IS NOT NULL"),
            sqlite_where=text("status = 'ready' AND media_revision IS NOT NULL"),
        ),
        Index(
            "idx_audiobook_audio_assets_source",
            "book_id",
            "track_id",
            "source_revision",
            "created_at",
        ),
        Index("idx_audiobook_audio_assets_last_used", "last_used_at"),
    )

    id: Mapped[str] = mapped_column(
        Text, primary_key=True, default=lambda: uuid.uuid4().hex
    )
    book_id: Mapped[str] = mapped_column(String(80), nullable=False)
    track_id: Mapped[str] = mapped_column(String(80), nullable=False)
    source_revision: Mapped[str] = mapped_column(String(64), nullable=False)
    media_revision: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="preparing")
    storage_key: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    byte_size: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    content_type: Mapped[Optional[str]] = mapped_column(String(160), nullable=True)
    failure_code: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    lease_token: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    lease_expires_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    last_used_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)


class AudiobookAudioSource(Base):
    """Verified association from upstream metadata to immutable chapter bytes."""

    __tablename__ = "audiobook_audio_sources"

    book_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    track_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    source_revision: Mapped[str] = mapped_column(String(64), primary_key=True)
    audio_asset_id: Mapped[str] = mapped_column(
        ForeignKey("audiobook_audio_assets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )


class AudiobookPreparedTranscript(Base):
    """Trusted timed text bound to one immutable RSS audio asset."""

    __tablename__ = "audiobook_prepared_transcripts"
    __table_args__ = (
        UniqueConstraint(
            "audio_asset_id",
            "language",
            name="uq_audiobook_prepared_transcripts_asset_language",
        ),
        Index(
            "idx_audiobook_prepared_transcripts_track",
            "book_id",
            "track_id",
            "created_at",
        ),
        Index(
            "uq_audiobook_prepared_transcripts_revision",
            "book_id",
            "track_id",
            "media_revision",
            "transcript_revision",
            unique=True,
        ),
    )

    id: Mapped[str] = mapped_column(
        Text, primary_key=True, default=lambda: uuid.uuid4().hex
    )
    audio_asset_id: Mapped[str] = mapped_column(
        ForeignKey("audiobook_audio_assets.id", ondelete="CASCADE"), nullable=False
    )
    book_id: Mapped[str] = mapped_column(String(80), nullable=False)
    track_id: Mapped[str] = mapped_column(String(80), nullable=False)
    media_revision: Mapped[str] = mapped_column(String(64), nullable=False)
    transcript_revision: Mapped[str] = mapped_column(String(64), nullable=False)
    language: Mapped[str] = mapped_column(String(35), default="und")
    storage_key: Mapped[str] = mapped_column(Text, nullable=False)
    segment_count: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)


class AudiobookProgressMutation(Base):
    """Durable idempotency receipt for one audiobook progress command."""

    __tablename__ = "audiobook_progress_mutations"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "content_id",
            "event_id",
            name="uq_audiobook_progress_mutations_scope_event",
        ),
        Index("idx_audiobook_progress_mutations_created", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    content_id: Mapped[str] = mapped_column(Text, nullable=False)
    event_id: Mapped[str] = mapped_column(String(80), nullable=False)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)


class AudiobookTranscriptionJob(Base):
    """Task state only; generated subtitles remain owned content files."""

    __tablename__ = "audiobook_transcription_jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'completed', 'failed')",
            name="ck_atj_status",
        ),
        Index("idx_atj_resource_created", "resource_key", "created_at"),
        Index("idx_atj_status_updated", "status", "updated_at"),
        # M4B chapters can address the same underlying audio/SRT. Serialize by
        # physical resource identity, not by user or visible chapter index.
        Index(
            "uq_atj_active_resource",
            "resource_key",
            unique=True,
            postgresql_where=text("status IN ('queued', 'running')"),
            sqlite_where=text("status IN ('queued', 'running')"),
        ),
    )

    id: Mapped[str] = mapped_column(
        Text, primary_key=True, default=lambda: uuid.uuid4().hex
    )
    user_id: Mapped[str] = mapped_column(Text)
    book_id: Mapped[str] = mapped_column(Text)
    track_index: Mapped[int] = mapped_column(Integer)
    track_id: Mapped[Optional[str]] = mapped_column(String(80), nullable=True)
    media_revision: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    source_kind: Mapped[str] = mapped_column(String(20), default="local")
    resource_key: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(20), default="queued")
    error_code: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime, default=utc_now)
    completed_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
