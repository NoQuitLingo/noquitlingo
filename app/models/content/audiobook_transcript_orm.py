"""Normalized timed text and private selections, separate from audio storage.

A document may be shared by many chapter/source publications (including M4B
chapters of one recording). Neither its digest nor a publication is an access
grant. Product readers must resolve current domain membership independently.
"""

from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    ForeignKeyConstraint,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.db.types import AppDateTime


class AudiobookTranscriptDocument(Base):
    __tablename__ = "audiobook_transcript_documents"
    __table_args__ = (
        CheckConstraint("length(id) = 64", name="ck_atd_digest"),
        CheckConstraint("format_version = 1", name="ck_atd_format"),
        CheckConstraint("segment_count >= 0", name="ck_atd_segments"),
        CheckConstraint("size_bytes > 0", name="ck_atd_size"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    format_version: Mapped[int] = mapped_column(Integer, nullable=False)
    # Canonical JSON text, not a path or an exported SRT. Text preserves the exact
    # semantic digest on both dialects and avoids driver-side JSON expansion.
    content_json: Mapped[str] = mapped_column(Text, nullable=False)
    segment_count: Mapped[int] = mapped_column(Integer, nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )


class AudiobookTranscriptStagingPart(Base):
    """Private operation scratch, never readable as a published transcript.

    The existing import/job owner serializes and retires its operation key; these
    rows add no user-facing upload state or retry queue. Final publication removes
    them atomically. Interrupted work remains attributable for targeted cleanup.
    """

    __tablename__ = "audiobook_transcript_staging_parts"
    __table_args__ = (
        CheckConstraint(
            "length(operation_key) BETWEEN 1 AND 120", name="ck_atsp_operation"
        ),
        CheckConstraint("length(document_id) = 64", name="ck_atsp_digest"),
        CheckConstraint("part_index >= 0", name="ck_atsp_index"),
        CheckConstraint(
            "length(content_text) BETWEEN 1 AND 65536", name="ck_atsp_content"
        ),
    )

    operation_key: Mapped[str] = mapped_column(String(120), primary_key=True)
    document_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    part_index: Mapped[int] = mapped_column(Integer, primary_key=True)
    content_text: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )


class AudiobookTranscriptSelection(Base):
    __tablename__ = "audiobook_transcript_selections"
    __table_args__ = (
        ForeignKeyConstraint(
            ["publication_id", "book_id", "track_id", "source_revision", "language"],
            [
                "audiobook_prepared_transcripts.id",
                "audiobook_prepared_transcripts.book_id",
                "audiobook_prepared_transcripts.track_id",
                "audiobook_prepared_transcripts.source_revision",
                "audiobook_prepared_transcripts.language",
            ],
            name="fk_ats_publication_scope",
            ondelete="RESTRICT",
        ),
    )

    user_id: Mapped[str] = mapped_column(Text, primary_key=True)
    book_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    track_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    source_revision: Mapped[str] = mapped_column(String(64), primary_key=True)
    publication_id: Mapped[str] = mapped_column(Text, nullable=False)
    language: Mapped[str] = mapped_column(String(35), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime, nullable=False, default=utc_now, server_default=func.now()
    )
