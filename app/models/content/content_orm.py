from datetime import datetime
from typing import Any, Dict, List, Optional
from sqlalchemy import (
    String,
    Integer,
    Float,
    Text,
    ForeignKey,
    Index,
    BigInteger,
    Boolean,
    JSON,
    CheckConstraint,
    UniqueConstraint,
    Computed,
    column,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.sql import func
from app.core.datetime_utils import utc_now
from app.core.db import Base
from app.db.types import AppDateTime, AppJSON
from app.db.learning_language import learning_language_check, learning_language_column
from app.db.source_item_catalog_v2 import catalog_metadata_expression_v2


class ContextResource(Base):
    """
    Unified context resource storage.
    Supports multiple context types: dictionary examples, stories, audio clips, etc.
    """

    __tablename__ = "context_resources"
    __table_args__ = (
        Index("idx_context_word", "word"),
        Index("idx_context_type", "context_type"),
        Index("idx_context_word_type", "word", "context_type"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    word: Mapped[str] = mapped_column(Text)
    sense_label: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # e.g., "v. to cook gently"
    context_type: Mapped[str] = mapped_column(
        Text
    )  # "dictionary_example" | "story" | "audio_clip" | "video_clip"

    text_content: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(
        Text
    )  # "Collins" | "LDOCE" | "ai_generated" | URL

    audio_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())

    # Relationships
    learning_records: Mapped[List["ContextLearningRecord"]] = relationship(
        "ContextLearningRecord", back_populates="context", cascade="all, delete-orphan"
    )


class ContextLearningRecord(Base):
    """
    Tracks user learning progress for each context resource.
    Supports SRS-style review scheduling.
    """

    __tablename__ = "context_learning_records"
    __table_args__ = (
        Index("idx_learning_user_context", "user_id", "context_id"),
        Index("idx_learning_status", "status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    context_id: Mapped[int] = mapped_column(ForeignKey("context_resources.id"))
    user_id: Mapped[str] = mapped_column(Text, default="default_user")

    status: Mapped[str] = mapped_column(
        Text, default="unseen"
    )  # unseen / learning / mastered
    last_practiced_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    practice_count: Mapped[int] = mapped_column(Integer, default=0)

    # Relationship
    context: Mapped["ContextResource"] = relationship(
        "ContextResource", back_populates="learning_records"
    )


class WordBook(Base):
    """
    Metadata for a vocabulary book (e.g., CET4, CET6, COCA).
    """

    __tablename__ = "word_books"
    __table_args__ = (learning_language_check(),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    learning_language: Mapped[str] = learning_language_column()
    code: Mapped[str] = mapped_column(
        String, unique=True, index=True
    )  # e.g., 'cet4', 'coca'
    name: Mapped[str] = mapped_column(Text)  # e.g., 'CET-4 Core Vocabulary'
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    entries: Mapped[List["WordBookEntry"]] = relationship(
        "WordBookEntry", back_populates="book", cascade="all, delete-orphan"
    )


class WordBookEntry(Base):
    """
    A single word entry in a book.
    """

    __tablename__ = "word_book_entries"
    __table_args__ = (
        Index("idx_book_entry_word", "book_id", "word"),
        Index("idx_book_entry_sequence", "book_id", "sequence"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    book_id: Mapped[int] = mapped_column(ForeignKey("word_books.id"))
    word: Mapped[str] = mapped_column(Text)
    sequence: Mapped[int] = mapped_column(Integer, default=0)  # Priority/Frequency rank

    book: Mapped["WordBook"] = relationship("WordBook", back_populates="entries")


class ContentSource(Base):
    """Global content source details (one row per source_id)."""

    __tablename__ = "content_sources"
    __table_args__ = (
        UniqueConstraint("source_id", name="uq_content_sources_source_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    cover_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    detail_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    status: Mapped[str] = mapped_column(Text, default="active")
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class UserLibraryCollection(Base):
    """User-visible group of local library folders."""

    __tablename__ = "user_library_collections"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "source_id",
            "collection_key",
            name="uq_user_library_collections_key",
        ),
        Index(
            "idx_user_library_collections_source_status",
            "user_id",
            "source_id",
            "status",
        ),
        Index(
            "idx_user_library_collections_home",
            "user_id",
            "pinned_home",
            "home_sort_order",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_db_id: Mapped[int] = mapped_column(ForeignKey("content_sources.id"))
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    collection_key: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    match_rules_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    origin: Mapped[str] = mapped_column(Text, default="fallback")
    fingerprint: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    pinned_home: Mapped[bool] = mapped_column(Boolean, default=False)
    home_sort_order: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(Text, default="active")
    customized_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime, nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )

    source: Mapped["ContentSource"] = relationship("ContentSource")


class LibraryCollectionGenerationState(Base):
    """LLM/fallback generation state for local library folder collections."""

    __tablename__ = "library_collection_generation_states"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "source_id",
            name="uq_library_collection_generation_source",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    folder_fingerprint: Mapped[str] = mapped_column(Text, nullable=False)
    strategy: Mapped[str] = mapped_column(Text, default="fallback")
    status: Mapped[str] = mapped_column(Text, default="fallback")
    model: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    groups_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class LibraryCollectionIntent(Base):
    """Confirmed collection intent and pending manual-classification state."""

    __tablename__ = "library_collection_intents"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "source_id",
            name="uq_library_collection_intents_source",
        ),
        Index(
            "idx_library_collection_intents_status",
            "status",
            "updated_at",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_db_id: Mapped[int] = mapped_column(ForeignKey("content_sources.id"))
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    instruction: Mapped[str] = mapped_column(Text, nullable=False)
    inventory_fingerprint: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, default="completed")
    model: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    pending_item_ids_json: Mapped[List[str]] = mapped_column(JSON, default=list)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )

    source: Mapped["ContentSource"] = relationship("ContentSource")


class SourceItem(Base):
    """Source shelf item metadata."""

    __tablename__ = "source_items"
    __table_args__ = (
        UniqueConstraint("source_db_id", "item_id", name="uq_source_items_scope_item"),
        Index("idx_source_items_source_status", "source_db_id", "status"),
        Index("idx_source_items_active_epub_artifact", "active_epub_artifact_key"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_db_id: Mapped[int] = mapped_column(ForeignKey("content_sources.id"))
    item_id: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    cover_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    item_type: Mapped[str] = mapped_column(Text, default="unknown")
    size_bytes: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    checksum: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    active_epub_artifact_key: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(Text, default="active")
    capabilities_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    detail_json: Mapped[Dict[str, Any]] = mapped_column(
        JSON,
        default=dict,
        deferred=True,
        deferred_group="source_item_content",
        deferred_raiseload=True,
    )
    # Database-owned catalog fields keep directory reads independent of the
    # diagnostics/alias graph, with no application-side synchronization.
    catalog_metadata_json: Mapped[Dict[str, Any]] = mapped_column(
        JSON,
        Computed(catalog_metadata_expression_v2(), persisted=True),
        nullable=False,
    )
    # Inventory and admission queries must not detoast the full diagnostics JSON.
    # Stored generation keeps every ORM/Core/raw-SQL writer atomic with detail_json.
    source_format: Mapped[Optional[str]] = mapped_column(
        Text,
        Computed(
            column("detail_json", JSON)["source_format"].as_string(), persisted=True
        ),
    )
    index_status: Mapped[Optional[str]] = mapped_column(
        Text,
        Computed(
            column("detail_json", JSON)["index_status"].as_string(), persisted=True
        ),
    )
    local_book_id: Mapped[Optional[str]] = mapped_column(
        Text,
        Computed(
            column("detail_json", JSON)["local_book_id"].as_string(), persisted=True
        ),
    )
    # Only the private plain-text admission branch uses this value. Imported
    # content still requires an active LibraryEntry, regardless of JSON ownership.
    plain_text_owner_user_id: Mapped[Optional[str]] = mapped_column(
        Text,
        Computed(
            column("detail_json", JSON)["owner_user_id"].as_string(), persisted=True
        ),
    )
    library_folder_key: Mapped[Optional[str]] = mapped_column(
        Text,
        Computed(
            column("detail_json", JSON)["library_folder_key"].as_string(),
            persisted=True,
        ),
    )
    resources_json: Mapped[Dict[str, Any]] = mapped_column(
        JSON,
        default=dict,
        deferred=True,
        deferred_group="source_item_content",
        deferred_raiseload=True,
    )
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )

    source: Mapped["ContentSource"] = relationship("ContentSource")


class SourceItemUnit(Base):
    """Indexed unit/chapter metadata for source items."""

    __tablename__ = "source_item_units"
    __table_args__ = (
        UniqueConstraint(
            "source_item_id",
            "unit_index",
            name="uq_source_item_units_item_index",
        ),
        Index("idx_source_item_units_source_id", "source_id"),
        Index("idx_source_item_units_item_status", "source_item_id", "status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_item_id: Mapped[int] = mapped_column(
        ForeignKey("source_items.id", ondelete="CASCADE"), nullable=False
    )
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    unit_index: Mapped[int] = mapped_column(Integer, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    preview: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    progress_unit: Mapped[str] = mapped_column(Text, nullable=False)
    progress_total: Mapped[int] = mapped_column(Integer, default=0)
    word_count: Mapped[int] = mapped_column(Integer, default=0)
    content_profile: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    capabilities_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    detail_json: Mapped[Dict[str, Any]] = mapped_column(
        JSON,
        default=dict,
        deferred=True,
        deferred_group="source_unit_content",
        deferred_raiseload=True,
    )
    status: Mapped[str] = mapped_column(Text, default="active")
    indexed_generation: Mapped[int] = mapped_column(Integer, default=0)
    indexed_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )

    item: Mapped["SourceItem"] = relationship("SourceItem")


class ContentAnnotation(Base):
    """User-owned annotations for content surfaces."""

    __tablename__ = "content_annotations"
    __table_args__ = (
        Index(
            "idx_content_annotations_user_source", "user_id", "source_type", "source_id"
        ),
        Index(
            "idx_content_annotations_user_page", "user_id", "source_id", "page_index"
        ),
        Index(
            "idx_content_annotations_user_source_revision",
            "user_id",
            "source_id",
            "document_revision",
        ),
        Index(
            "uq_content_annotations_user_client_id", "user_id", "client_id", unique=True
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    client_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    deleted_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    annotation_type: Mapped[str] = mapped_column(Text, nullable=False)
    document_revision: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    page_index: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    rects: Mapped[List[Dict[str, Any]]] = mapped_column(JSON, nullable=False)
    color: Mapped[str] = mapped_column(Text, nullable=False)
    coordinate_space: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    page_box: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    page_x: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    page_y: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    page_width: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    page_height: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    page_user_unit: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    page_rotation: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    pdf_quad_points: Mapped[Optional[List[Dict[str, Any]]]] = mapped_column(
        JSON, nullable=True
    )
    selector: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class ContentNote(Base):
    """Versioned user-authored notes anchored to sentence-based content."""

    __tablename__ = "content_notes"
    __table_args__ = (
        CheckConstraint("version >= 1", name="ck_content_notes_positive_version"),
        Index(
            "idx_content_notes_user_unit_updated",
            "user_id",
            "source_type",
            "source_id",
            "updated_at",
        ),
        Index(
            "idx_content_notes_user_item_updated",
            "user_id",
            "source_type",
            "item_id",
            "updated_at",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    item_id: Mapped[str] = mapped_column(Text, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    quote: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    locator: Mapped[Dict[str, Any]] = mapped_column(AppJSON, nullable=False)
    version: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=1,
        server_default="1",
    )
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        default=utc_now,
        server_default=func.now(),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        default=utc_now,
        server_default=func.now(),
        onupdate=utc_now,
        nullable=False,
    )
    deleted_at: Mapped[Optional[datetime]] = mapped_column(
        AppDateTime,
        nullable=True,
    )


class ContentIndexState(Base):
    """Durable scan state for content index scopes."""

    __tablename__ = "content_index_states"
    __table_args__ = (UniqueConstraint("scope", name="uq_content_index_states_scope"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    scope: Mapped[str] = mapped_column(Text, nullable=False)
    generation: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(Text, default="idle")
    rerun_requested: Mapped[bool] = mapped_column(Boolean, default=False)
    last_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    stats_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    started_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class ContentOcrJob(Base):
    """Persistent background OCR job progress for content items."""

    __tablename__ = "content_ocr_jobs"
    __table_args__ = (
        Index("idx_content_ocr_jobs_user_source", "user_id", "source_id"),
        Index("idx_content_ocr_jobs_user_status", "user_id", "status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(Text, nullable=False, default="comic")
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    document_revision: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    target_scope: Mapped[str] = mapped_column(Text, nullable=False, default="item")
    trigger: Mapped[str] = mapped_column(
        Text, nullable=False, default="manual_item_batch"
    )
    status: Mapped[str] = mapped_column(Text, nullable=False, default="queued")
    total_targets: Mapped[int] = mapped_column(Integer, default=0)
    processed_targets: Mapped[int] = mapped_column(Integer, default=0)
    ready_targets: Mapped[int] = mapped_column(Integer, default=0)
    no_text_targets: Mapped[int] = mapped_column(Integer, default=0)
    failed_targets: Mapped[int] = mapped_column(Integer, default=0)
    force_rescan: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    started_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class ContentOcrResultRecord(Base):
    """Durable OCR result for a content target."""

    __tablename__ = "content_ocr_results"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "source_id",
            "target_kind",
            "target_id",
            "document_revision",
            "schema_version",
            "engine_signature",
            "normalization_signature",
            name="uq_content_ocr_results_versioned_target",
        ),
        Index(
            "idx_content_ocr_results_lookup",
            "user_id",
            "source_id",
            "target_kind",
            "target_id",
            "document_revision",
        ),
        Index("idx_content_ocr_results_user_source", "user_id", "source_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_kind: Mapped[str] = mapped_column(Text, nullable=False)
    target_id: Mapped[str] = mapped_column(Text, nullable=False)
    target_index: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    document_revision: Mapped[str] = mapped_column(
        Text, nullable=False, default="unversioned"
    )
    status: Mapped[str] = mapped_column(Text, nullable=False)
    schema_version: Mapped[str] = mapped_column(Text, nullable=False)
    engine_signature: Mapped[str] = mapped_column(Text, nullable=False)
    normalization_signature: Mapped[str] = mapped_column(Text, nullable=False)
    result_json: Mapped[Dict[str, Any]] = mapped_column(JSON, nullable=False)
    generated_at: Mapped[datetime] = mapped_column(AppDateTime, nullable=False)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )
