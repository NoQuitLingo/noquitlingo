from datetime import datetime
import uuid
from typing import Dict, List
from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    String,
    Integer,
    Text,
    JSON,
    Index,
    LargeBinary,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func
from app.core.db import Base
from app.db.types import AppDateTime


class SentenceCollocationCache(Base):
    """Cached collocation detection results per sentence."""

    __tablename__ = "sentence_collocation_cache"
    __table_args__ = (Index("idx_collocation_hash", "sentence_hash", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    sentence_hash: Mapped[str] = mapped_column(
        String(32), unique=True, index=True
    )  # MD5 hash
    sentence_preview: Mapped[str] = mapped_column(Text)  # First 100 chars for debugging

    # Cached collocations as JSON array
    collocations: Mapped[List[Dict]] = mapped_column(JSON, default=list)

    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())


class ContextExplanationCache(Base):
    """Cached word/phrase explanations per context/style across learning scenarios."""

    __tablename__ = "context_explanation_cache"
    __table_args__ = (
        Index("idx_context_explain_hash", "cache_key", unique=True),
        Index(
            "idx_context_explain_style_model_prompt",
            "style",
            "model_signature",
            "prompt_version",
        ),
        Index("idx_context_explain_created_at", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    cache_key: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    text: Mapped[str] = mapped_column(Text)
    sentence_preview: Mapped[str] = mapped_column(Text)
    style: Mapped[str] = mapped_column(String(32), nullable=False)
    model_signature: Mapped[str] = mapped_column(String(128), nullable=False)
    prompt_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    explanation: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())


class GeneratedImage(Base):
    """
    Cache for AI-generated images for word/context pairs.
    """

    __tablename__ = "generated_images"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    word: Mapped[str] = mapped_column(String(100), index=True, nullable=False)
    context_hash: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    sentence: Mapped[str] = mapped_column(Text, nullable=False)
    image_prompt: Mapped[str] = mapped_column(Text, nullable=False)
    image_data: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    managed_object_id: Mapped[str | None] = mapped_column(
        String(32),
        ForeignKey(
            "managed_objects.id", name="fk_generated_images_object", ondelete="RESTRICT"
        ),
        nullable=True,
    )
    mime_type: Mapped[str] = mapped_column(String(20), default="image/png")
    model: Mapped[str] = mapped_column(String(50), default="cogview-4")
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())

    __table_args__ = (
        CheckConstraint(
            "(managed_object_id IS NOT NULL AND image_data IS NULL) OR "
            "(managed_object_id IS NULL AND image_data IS NOT NULL)",
            name="ck_generated_images_storage",
        ),
        Index(
            "ux_generated_images_word_context",
            "word",
            "context_hash",
            unique=True,
        ),
    )
