"""SQL-only retained transcript bindings for an explicitly reviewed migration.

The offline migration owner supplies verified normalized documents and fences
item/source/history/selection snapshots in the same transaction. These helpers
neither read files nor authorize a reader, infer a default, select for an account,
commit, or delete historical path evidence. They are not a runtime repair path.
"""

from dataclasses import dataclass, replace
from datetime import datetime
import re

from sqlalchemy import LargeBinary, cast, func, or_, select, update

from app.db.upsert import with_for_update_if_supported
from app.models.content.audiobook_orm import AudiobookPreparedTranscript as Publication
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
    TranscriptIdentity,
    TranscriptPublicationError,
    _document_reference,
    _insert,
    get_normalized_transcript_publication,
)


@dataclass(frozen=True)
class RetainedTranscript:
    id: str
    identity: TranscriptIdentity
    language: str
    transcript_revision: str
    storage_key: str | None
    segment_count: int
    created_at: datetime
    updated_at: datetime
    document_id: str | None = None

    def __post_init__(self):
        if (
            not isinstance(self.id, str)
            or not 1 <= len(self.id) <= 128
            or not isinstance(self.identity, TranscriptIdentity)
            or not isinstance(self.language, str)
            or not 1 <= len(self.language) <= 35
            or not isinstance(self.transcript_revision, str)
            or re.fullmatch(r"[0-9a-f]{64}", self.transcript_revision) is None
            or type(self.segment_count) is not int
            or self.segment_count < 0
            or any(
                not isinstance(value, datetime) or value.utcoffset() is None
                for value in (self.created_at, self.updated_at)
            )
            or (
                self.storage_key is not None
                and (
                    not isinstance(self.storage_key, str)
                    or not 1 <= len(self.storage_key.encode("utf-8")) <= 4096
                    or "\x00" in self.storage_key
                )
            )
            or (
                self.document_id is not None
                and (
                    not isinstance(self.document_id, str)
                    or re.fullmatch(r"[0-9a-f]{64}", self.document_id) is None
                )
            )
        ):
            raise TranscriptPublicationError()

    def values(self):
        return {
            "id": self.id,
            "book_id": self.identity.book_id,
            "track_id": self.identity.track_id,
            "source_revision": self.identity.source_revision,
            "language": self.language,
            "transcript_revision": self.transcript_revision,
            "storage_key": self.storage_key,
            "segment_count": self.segment_count,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "document_id": self.document_id,
        }


async def read_retained_transcript(
    db, publication_id: str
) -> RetainedTranscript | None:
    """Lock and read one bounded private binding, never normalized text/history.

    Caller already owns the item-first writer fence (including SQLite's writer).
    Missing and oversized/malformed bindings fail closed without transporting a
    giant legacy path. A migration journal may retain this private snapshot; a
    public DTO must not expose it.
    """
    if not isinstance(publication_id, str) or not 1 <= len(publication_id) <= 128:
        raise TranscriptPublicationError()
    statement = select(
        Publication.id,
        Publication.book_id,
        Publication.track_id,
        Publication.source_revision,
        Publication.language,
        Publication.transcript_revision,
        Publication.storage_key,
        Publication.segment_count,
        Publication.created_at,
        Publication.updated_at,
        Publication.document_id,
    ).where(
        Publication.id == publication_id,
        *(
            or_(
                column.is_(None),
                (
                    func.length(cast(column, LargeBinary))
                    if db.get_bind().dialect.name == "sqlite"
                    else func.octet_length(column)
                )
                <= maximum,
            )
            for column, maximum in (
                (Publication.book_id, 4 * 255),
                (Publication.track_id, 4 * 80),
                (Publication.source_revision, 64),
                (Publication.language, 4 * 35),
                (Publication.transcript_revision, 64),
                (Publication.storage_key, 4096),
                (Publication.document_id, 64),
            )
        ),
    )
    row = (await db.execute(with_for_update_if_supported(statement, db))).one_or_none()
    if row is None:
        return None
    return RetainedTranscript(
        row.id,
        TranscriptIdentity(row.book_id, row.track_id, row.source_revision),
        row.language,
        row.transcript_revision,
        row.storage_key,
        row.segment_count,
        row.created_at,
        row.updated_at,
        row.document_id,
    )


async def _require_document(db, retained, document):
    if (
        not isinstance(document, TranscriptDocumentReference)
        or retained.segment_count != document.segment_count
        or await _document_reference(db, document.id) != document
    ):
        raise TranscriptPublicationError()


async def normalize_retained_transcript(
    db, *, expected: RetainedTranscript, document: TranscriptDocumentReference
):
    """Attach verified text to the EXACT reviewed legacy row; preserve everything else.

    Replay of this same conversion is harmless. A different document, revision,
    language, path, count, source or timestamp is a conflict, not permission to
    replace history. Existing account selections retain their IDs and timestamps.
    """
    if (
        not isinstance(expected, RetainedTranscript)
        or expected.storage_key is None
        or expected.document_id is not None
    ):
        raise TranscriptPublicationError()
    await _require_document(db, expected, document)
    current = await read_retained_transcript(db, expected.id)
    after = replace(expected, document_id=document.id)
    if current not in (expected, after):
        raise TranscriptPublicationError("audiobook.transcript.retained_changed")
    if current == expected:
        await db.execute(
            update(Publication)
            .where(Publication.id == expected.id, Publication.document_id.is_(None))
            .values(document_id=document.id)
        )
    # This narrow reader already allows a public revision independent of the
    # normalized-document digest. Do not substitute a new revision or UUID.
    return await get_normalized_transcript_publication(
        db, publication_id=expected.id, identity=expected.identity
    )


async def publish_retained_default(
    db,
    *,
    publication_id: str,
    identity: TranscriptIdentity,
    language: str,
    transcript_revision: str,
    document: TranscriptDocumentReference,
    instant: datetime,
):
    """Create one explicitly approved default absent from legacy SQL publications.

    ID/time/revision come from the reviewed journal, never the newest history or
    the current clock. Conflicting IDs/scopes fail closed; this does not convert
    an unreviewed legacy row or initialize an account selection.
    """
    if not isinstance(document, TranscriptDocumentReference):
        raise TranscriptPublicationError()
    expected = RetainedTranscript(
        publication_id,
        identity,
        language,
        transcript_revision,
        None,
        document.segment_count,
        instant,
        instant,
        document.id,
    )
    await _require_document(db, expected, document)
    await db.execute(
        _insert(db, Publication).values(**expected.values()).on_conflict_do_nothing()
    )
    if await read_retained_transcript(db, publication_id) != expected:
        raise TranscriptPublicationError("audiobook.transcript.retained_changed")
    return await get_normalized_transcript_publication(
        db, publication_id=publication_id, identity=identity
    )
