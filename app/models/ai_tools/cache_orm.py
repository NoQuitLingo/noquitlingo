from datetime import datetime
from typing import Dict, List

from sqlalchemy import JSON, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func
from app.core.db import Base
from app.db.types import AppDateTime


class SentenceCollocationCache(Base):
    """Cached collocation detection results per sentence."""

    __tablename__ = "sentence_collocation_cache"
    __table_args__ = (Index("idx_collocation_hash", "sentence_hash", unique=True),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    sentence_hash: Mapped[str] = mapped_column(String(32))  # MD5 hash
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
    cache_key: Mapped[str] = mapped_column(String(32))
    text: Mapped[str] = mapped_column(Text)
    sentence_preview: Mapped[str] = mapped_column(Text)
    style: Mapped[str] = mapped_column(String(32), nullable=False)
    model_signature: Mapped[str] = mapped_column(String(128), nullable=False)
    prompt_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    explanation: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, server_default=func.now())
