from datetime import date, datetime
from uuid import uuid4
from typing import Any, Dict, List, Optional
from sqlalchemy import (
    CheckConstraint,
    Date,
    Integer,
    Text,
    Float,
    Boolean,
    JSON,
    Index,
    UniqueConstraint,
    ForeignKey,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func
from app.core.db import Base
from app.db.types import AppDateTime
from app.db.learning_language import learning_language_check, learning_language_column
from app.core.datetime_utils import utc_now
from app.db.indexes import partial_index
from app.language_core import canonicalize_text, classify_item


def _progress_activity_default(context) -> datetime:
    updated_at = context.get_current_parameters().get("updated_at")
    return updated_at if isinstance(updated_at, datetime) else utc_now()


# Keep internal ORM seeders on the same processor as the explicit writer.
# SQLAlchemy invokes defaults only for fields which were actually omitted.
def _vocab_item_type(context) -> str:
    values = context.get_current_parameters()
    return classify_item(values["word"], values["learning_language"])


def _vocab_canonical_text(context) -> str:
    values = context.get_current_parameters()
    return canonicalize_text(values["word"], values["learning_language"])


class VocabLearningLog(Base):
    """
    Records each word inspection with source context.
    Enables "Where did I learn this word?" during review.
    """

    __tablename__ = "vocab_learning_logs"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint(
            "user_id",
            "lookup_key",
            name="uq_vocab_log_user_lookup_key",
        ),
        CheckConstraint("lookup_count >= 1", name="ck_vocab_log_lookup_count_positive"),
        CheckConstraint(
            "item_type IN ('word', 'phrase')", name="ck_vocab_log_item_type"
        ),
        CheckConstraint("canonical_text <> ''", name="ck_vocab_log_canonical_text"),
        Index(
            "idx_vocab_log_user_lexical",
            "user_id",
            "learning_language",
            "item_type",
            "canonical_text",
        ),
        Index(
            "idx_vocab_log_language_lookup",
            "user_id",
            "learning_language",
            "last_looked_up_at",
            "id",
        ),
        Index("idx_vocab_log_user_word", "user_id", "word"),
        Index("idx_vocab_log_user_word_created", "user_id", "word", "created_at"),
        Index(
            "idx_vocab_log_user_created_id",
            "user_id",
            "created_at",
            "id",
        ),
        Index(
            "idx_vocab_log_user_last_lookup_id",
            "user_id",
            "last_looked_up_at",
            "id",
        ),
        Index("idx_vocab_log_source", "source_type", "source_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, default="default_user", index=True)
    learning_language: Mapped[str] = learning_language_column()
    word: Mapped[str] = mapped_column(Text, index=True)
    item_type: Mapped[str] = mapped_column(
        Text().evaluates_none(), default=_vocab_item_type
    )
    canonical_text: Mapped[str] = mapped_column(
        Text().evaluates_none(), default=_vocab_canonical_text
    )
    lookup_key: Mapped[str] = mapped_column(Text)
    lookup_count: Mapped[int] = mapped_column(
        Integer,
        default=1,
        server_default=text("1"),
    )

    # Source context
    source_type: Mapped[str] = mapped_column(
        Text
    )  # epub | rss | podcast | plain_text | dictionary
    source_id: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # e.g., "epub:economist_2024_01"
    context_sentence: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # The sentence where word was encountered
    source_title_snapshot: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    chapter_title_snapshot: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    audio_timestamp: Mapped[Optional[float]] = mapped_column(
        Integer, nullable=True
    )  # For audio sources (seconds)

    # Timestamps
    first_looked_up_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now()
    )
    last_looked_up_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now()
    )
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())


class UserComprehensionProfile(Base):
    """
    Stores a user's overall comprehension profile, derived from various learning activities.
    This profile can be used to personalize content difficulty, highlight suggestions,
    and diagnose learning gaps.
    """

    __tablename__ = "user_comprehension_profiles"
    __table_args__ = (
        learning_language_check(),
        Index("idx_comprehension_user", "user_id", "learning_language", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, default="default_user")

    learning_language: Mapped[str] = learning_language_column()

    # Overall proficiency scores (e.g., CEFR level, internal score)
    overall_score: Mapped[float] = mapped_column(Float, default=0.0)
    cefr_level: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # A1, A2, B1, B2, C1, C2

    # Detailed skill scores (e.g., grammar, vocabulary, listening, reading)
    grammar_score: Mapped[float] = mapped_column(Float, default=0.0)
    vocabulary_score: Mapped[float] = mapped_column(Float, default=0.0)
    reading_speed_wpm: Mapped[int] = mapped_column(Integer, default=0)
    listening_comprehension_score: Mapped[float] = mapped_column(Float, default=0.0)

    # Learning gap indicators (e.g., common grammar errors, weak vocabulary areas)
    common_grammar_gaps: Mapped[List[str]] = mapped_column(JSON, default=list)
    weak_vocabulary_topics: Mapped[List[str]] = mapped_column(JSON, default=list)

    # Timestamps
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class ReadingSession(Base):
    """
    Tracks reading sessions with mixed signals for accurate input measurement.
    Uses time tracking, scroll behavior, and word clicks to validate reading quality.
    """

    __tablename__ = "reading_sessions"
    __table_args__ = (
        Index("idx_reading_sessions_user", "user_id"),
        Index("idx_reading_sessions_source", "source_type", "source_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, default="default_user")
    source_type: Mapped[str] = mapped_column(Text)  # epub, rss
    source_id: Mapped[str] = mapped_column(Text)  # article identifier

    # Article metadata (cached at session start)
    article_title: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    total_word_count: Mapped[int] = mapped_column(Integer, default=0)
    total_sentences: Mapped[int] = mapped_column(Integer, default=0)

    # Session lifecycle
    started_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    ended_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    last_active_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now()
    )

    # Reading progress tracking
    max_sentence_reached: Mapped[int] = mapped_column(Integer, default=0)

    # Quality signals
    total_active_seconds: Mapped[int] = mapped_column(Integer, default=0)
    total_idle_seconds: Mapped[int] = mapped_column(Integer, default=0)
    word_click_count: Mapped[int] = mapped_column(Integer, default=0)
    scroll_jump_count: Mapped[int] = mapped_column(Integer, default=0)

    # Calculated results
    reading_quality: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # high/medium/low/skimmed
    validated_word_count: Mapped[int] = mapped_column(Integer, default=0)


class ContentProgress(Base):
    """Current anchor for a user within one canonical content unit."""

    __tablename__ = "content_progress"
    __table_args__ = (
        Index("idx_content_progress_user", "user_id"),
        Index("idx_content_progress_by_user_updated", "user_id", "updated_at"),
        Index(
            "idx_content_progress_user_activity",
            "user_id",
            "last_activity_at",
        ),
        Index("idx_content_progress_source", "source_type", "source_id"),
        CheckConstraint(
            "anchor_kind IN ('sentence', 'page')",
            name="ck_content_progress_anchor_kind",
        ),
        CheckConstraint(
            "anchor_index >= 0",
            name="ck_content_progress_anchor_index",
        ),
        UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            name="uq_content_progress_user_source",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    document_revision: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    anchor_kind: Mapped[str] = mapped_column(Text, nullable=False)
    anchor_index: Mapped[int] = mapped_column(Integer, nullable=False)
    word_counted_anchor_index: Mapped[Optional[int]] = mapped_column(
        Integer, nullable=True
    )
    word_counted_total: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    is_completed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    completed_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    last_activity_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        default=_progress_activity_default,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class ContentActivityDaily(Base):
    """Active learning seconds aggregated by local day and mode."""

    __tablename__ = "content_activity_daily"
    __table_args__ = (
        Index("idx_content_activity_daily_user_date", "user_id", "local_date"),
        Index("idx_content_activity_daily_source", "source_type", "source_id"),
        CheckConstraint(
            "mode IN ('reading', 'sentence_study', 'youtube', "
            "'podcast_normal', 'podcast_intensive')",
            name="ck_content_activity_daily_mode",
        ),
        CheckConstraint(
            "active_seconds >= 0",
            name="ck_content_activity_daily_active_seconds",
        ),
        UniqueConstraint(
            "user_id",
            "source_type",
            "source_id",
            "mode",
            "local_date",
            name="uq_content_activity_daily_user_source_mode_date",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    source_id: Mapped[str] = mapped_column(Text, nullable=False)
    mode: Mapped[str] = mapped_column(Text, nullable=False)
    local_date: Mapped[date] = mapped_column(Date, nullable=False)
    active_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    word_count_delta: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class SentenceLearningRecord(Base):
    """Records user learning progress for each sentence in ASL (Adaptive Sentence Learning) mode."""

    __tablename__ = "sentence_learning_records"
    __table_args__ = (
        learning_language_check(),
        Index("idx_slr_user_source", "user_id", "source_type", "source_id"),
        Index("idx_slr_user_updated", "user_id", "updated_at"),
        Index("idx_slr_language_updated", "user_id", "learning_language", "updated_at"),
        Index("idx_slr_source_sentence", "source_id", "sentence_index"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, default="default_user")

    learning_language: Mapped[str] = learning_language_column()
    # Sentence location (reference only, not storing full text)
    source_type: Mapped[str] = mapped_column(Text)  # epub, rss
    source_id: Mapped[str] = mapped_column(Text)  # e.g., "epub:file.epub:3"
    sentence_index: Mapped[int] = mapped_column(Integer)
    sentence_text: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # Store for review display

    # User interaction
    initial_response: Mapped[str] = mapped_column(Text)  # clear, unclear
    unclear_choice: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # vocabulary (words), grammar (structure), meaning (context), both (everything)
    simplified_response: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # got_it, still_unclear
    word_clicks: Mapped[List[str]] = mapped_column(JSON, default=list)
    phrase_clicks: Mapped[List[str]] = mapped_column(
        JSON, default=list
    )  # Collocation/phrase clicks
    dwell_time_ms: Mapped[int] = mapped_column(Integer, default=0)
    word_count: Mapped[int] = mapped_column(Integer, default=0)  # Words in the sentence

    # Diagnosis
    diagnosed_gap_type: Mapped[Optional[str]] = mapped_column(
        Text, nullable=True
    )  # vocabulary, structure, meaning, fundamental, collocation
    diagnosed_patterns: Mapped[List[str]] = mapped_column(JSON, default=list)
    interaction_log: Mapped[List[Dict[str, Any]]] = mapped_column(
        JSON, default=list
    )  # Added for storing detailed events
    confidence: Mapped[float] = mapped_column(
        Integer, default=0
    )  # SQLite doesn't have Float, use Integer

    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class StudyBasketState(Base):
    """Persisted intensive listening study basket per user/content scope."""

    __tablename__ = "study_basket_states"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "source_type",
            "content_id",
            name="uq_study_basket_scope",
        ),
        Index("idx_study_basket_user_updated", "user_id", "updated_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, default="default_user", index=True)
    source_type: Mapped[str] = mapped_column(Text)
    content_id: Mapped[str] = mapped_column(Text)
    lookup_items: Mapped[List[Dict[str, Any]]] = mapped_column(JSON, default=list)
    bookmarked_sentences: Mapped[List[Dict[str, Any]]] = mapped_column(
        JSON, default=list
    )
    unclear_marks: Mapped[List[Dict[str, Any]]] = mapped_column(JSON, default=list)
    version: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    tombstones: Mapped[Dict[str, int]] = mapped_column(
        JSON, default=dict, server_default="{}"
    )
    applied_mutation_ids: Mapped[List[str]] = mapped_column(
        JSON, default=list, server_default="[]"
    )

    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class ContentProgressCursor(Base):
    """Canonical per-content progress cursor across learning modes."""

    __tablename__ = "content_progress_cursors"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "source_type",
            "content_id",
            name="uq_content_progress_scope",
        ),
        Index("idx_content_progress_user_updated", "user_id", "updated_at"),
        Index(
            "idx_content_progress_cursor_user_activity",
            "user_id",
            "last_activity_at",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, default="default_user", index=True)
    source_type: Mapped[str] = mapped_column(Text)
    content_id: Mapped[str] = mapped_column(Text)

    # Canonical cursor. For audiobook this is track + position.
    track_index: Mapped[int] = mapped_column(Integer, default=0)
    position_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    duration_seconds: Mapped[float] = mapped_column(Float, default=0.0)
    is_finished: Mapped[bool] = mapped_column(Boolean, default=False)

    # Last mode is informational only (for resume entry choice), not a separate progress.
    last_mode: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    # Typed locator for future sentence/page/region progress while legacy fields remain.
    locator: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)

    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    last_activity_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        default=_progress_activity_default,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class UserActionEvent(Base):
    """Structured key-learning action event for user behavior timeline."""

    __tablename__ = "user_action_events"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "dedupe_key",
            name="uq_user_action_events_user_dedupe",
        ),
        Index("idx_user_action_events_user_time", "user_id", "occurred_at"),
        Index(
            "idx_user_action_events_user_module_time",
            "user_id",
            "module",
            "occurred_at",
        ),
        Index("idx_user_action_events_name_time", "event_name", "occurred_at"),
        Index("idx_user_action_events_content_time", "content_id", "occurred_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, index=True)

    event_name: Mapped[str] = mapped_column(Text)
    module: Mapped[str] = mapped_column(Text)
    action: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(Text)

    source_type: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    source_id: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    content_id: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    session_id: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    duration_ms: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    position_seconds: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    count: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    success: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    error_code: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    event_version: Mapped[int] = mapped_column(Integer, default=1)
    client_event_id: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    dedupe_key: Mapped[str] = mapped_column(Text)

    attributes: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)

    occurred_at: Mapped[datetime] = mapped_column(AppDateTime)
    received_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now()
    )


class UserWordbook(Base):
    """Per-user reusable wordbook metadata across learning modes."""

    __tablename__ = "user_wordbooks"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint(
            "user_id",
            "learning_language",
            "comparison_name",
            name="uq_user_wordbooks_user_comparison_name",
        ),
        Index(
            "idx_user_wordbooks_user_active",
            "user_id",
            "learning_language",
            "is_active",
        ),
        Index("uq_user_wordbooks_lifetime", "lifetime_id", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    lifetime_id: Mapped[str] = mapped_column(Text, default=lambda: str(uuid4()))
    user_id: Mapped[str] = mapped_column(Text, index=True)
    name: Mapped[str] = mapped_column(Text)
    learning_language: Mapped[str] = learning_language_column()
    comparison_name: Mapped[str] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)

    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class UserWordbookEntry(Base):
    """A canonical word or phrase that belongs to a user wordbook."""

    __tablename__ = "user_wordbook_entries"
    __table_args__ = (
        UniqueConstraint(
            "book_id",
            "kind",
            "comparison_value",
            name="uq_user_wordbook_entries_book_comparison_value",
        ),
        Index("idx_user_wordbook_entries_book", "book_id"),
        CheckConstraint(
            "kind IN ('word', 'phrase')", name="ck_user_wordbook_entries_kind"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    book_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("user_wordbooks.id", ondelete="CASCADE"),
    )
    kind: Mapped[str] = mapped_column(Text)
    display_text: Mapped[str] = mapped_column(Text)
    comparison_value: Mapped[str] = mapped_column(Text)

    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())


class PracticeDay(Base):
    """Local-day container for practice sessions."""

    __tablename__ = "practice_days"
    __table_args__ = (
        learning_language_check(),
        UniqueConstraint(
            "user_id",
            "learning_language",
            "local_date",
            "timezone",
            name="uq_practice_days_user_date_timezone",
        ),
        Index(
            "idx_practice_days_user_date", "user_id", "learning_language", "local_date"
        ),
        CheckConstraint(
            "status IN ('active', 'completed')",
            name="ck_practice_days_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    learning_language: Mapped[str] = learning_language_column()
    local_date: Mapped[date] = mapped_column(Date, nullable=False)
    timezone: Mapped[str] = mapped_column(Text, nullable=False, default="UTC")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    daily_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    daily_memory_summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    session_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    total_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class PracticeSession(Base):
    """Recoverable practice scene within a PracticeDay."""

    __tablename__ = "practice_sessions"
    __table_args__ = (
        learning_language_check(),
        Index(
            "idx_practice_sessions_user_started",
            "user_id",
            "learning_language",
            "started_at",
        ),
        Index("idx_practice_sessions_day_started", "day_id", "started_at"),
        Index("idx_practice_sessions_source_session", "user_id", "source_session_id"),
        partial_index(
            "uq_practice_active_continuation_source",
            "user_id",
            "source_session_id",
            unique=True,
            where=text(
                "origin = 'continuation' "
                "AND status = 'active' "
                "AND source_session_id IS NOT NULL"
            ),
        ),
        CheckConstraint(
            "status IN ('active', 'completed', 'abandoned')",
            name="ck_practice_sessions_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    learning_language: Mapped[str] = learning_language_column()
    day_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("practice_days.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    origin: Mapped[str] = mapped_column(Text, nullable=False, default="practice_page")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    source_session_id: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    title: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ai_recommended_goal: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    difficulty: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    context_snapshot: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    summary: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    suggested_review_points: Mapped[List[Dict[str, Any]]] = mapped_column(
        JSON, default=list
    )
    user_feedback: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    started_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    completed_at: Mapped[Optional[datetime]] = mapped_column(AppDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class PracticeStep(Base):
    """Ordered user or AI step inside a practice session."""

    __tablename__ = "practice_steps"
    __table_args__ = (
        UniqueConstraint(
            "session_id",
            "step_order",
            name="uq_practice_steps_session_order",
        ),
        Index("idx_practice_steps_session_order", "session_id", "step_order"),
        Index("idx_practice_steps_user_created", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    session_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("practice_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    step_order: Mapped[int] = mapped_column(Integer, nullable=False)
    step_type: Mapped[str] = mapped_column(Text, nullable=False)
    prompt: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    user_input: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    ai_response: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    feedback_mode: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    metadata_json: Mapped[Dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())


class PracticeMemory(Base):
    """Compressed cross-session memory for future practice recommendations."""

    __tablename__ = "practice_memories"
    __table_args__ = (
        learning_language_check(),
        Index(
            "idx_practice_memories_user_status",
            "user_id",
            "learning_language",
            "status",
        ),
        Index(
            "idx_practice_memories_user_kind", "user_id", "learning_language", "kind"
        ),
        CheckConstraint(
            "status IN ('active', 'archived')",
            name="ck_practice_memories_status",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    learning_language: Mapped[str] = learning_language_column()
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    evidence_session_ids: Mapped[List[int]] = mapped_column(JSON, default=list)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.5)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )


class PracticeSettings(Base):
    """Practice defaults for one user."""

    __tablename__ = "practice_settings"
    __table_args__ = (
        UniqueConstraint("user_id", name="uq_practice_settings_user"),
        CheckConstraint(
            "feedback_mode IN ('target', 'explanation', 'bilingual')",
            name="ck_practice_settings_feedback_mode",
        ),
        CheckConstraint(
            "difficulty_preference IN ('auto', 'easy', 'core', 'stretch')",
            name="ck_practice_settings_difficulty",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False, index=True)
    feedback_mode: Mapped[str] = mapped_column(
        Text, nullable=False, default="bilingual"
    )
    difficulty_preference: Mapped[str] = mapped_column(
        Text, nullable=False, default="auto"
    )
    reflection_prompt_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    skeleton_hints_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True
    )
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, server_default=func.now(), onupdate=func.now()
    )
