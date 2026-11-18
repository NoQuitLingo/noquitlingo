"""SQL-only immutable transcript publication and account-choice primitives.

The domain owner must check current membership/source/job evidence before calling
these helpers in its short writer transaction. A digest, publication or private
choice is NOT an access grant. Preparation, hashing and decoding happen before or
after this SQL phase under separate work/memory admission. These helpers neither
commit the caller's transaction nor infer a choice from the newest publication.
"""

from dataclasses import dataclass
import re
import uuid

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.core.datetime_utils import utc_now
from app.models.content.audiobook_orm import AudiobookPreparedTranscript as Publication
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptSelection as Selection,
)
from app.services.content.audiobook.transcript_document import (
    PreparedTranscriptDocument,
)

_SHA256 = re.compile(r"[0-9a-f]{64}")


class TranscriptPublicationError(ValueError):
    def __init__(self, code="audiobook.transcript.integrity_failed"):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class TranscriptIdentity:
    book_id: str
    track_id: str
    source_revision: str

    def __post_init__(self):
        if (
            not isinstance(self.book_id, str)
            or not 1 <= len(self.book_id) <= 255
            or not isinstance(self.track_id, str)
            or not 1 <= len(self.track_id) <= 80
            or not isinstance(self.source_revision, str)
            or _SHA256.fullmatch(self.source_revision) is None
        ):
            raise TranscriptPublicationError()


@dataclass(frozen=True)
class TranscriptDocumentReference:
    id: str
    size_bytes: int
    segment_count: int
    format_version: int = 1

    def __post_init__(self):
        if (
            not isinstance(self.id, str)
            or _SHA256.fullmatch(self.id) is None
            or type(self.size_bytes) is not int
            or self.size_bytes <= 0
            or type(self.segment_count) is not int
            or self.segment_count < 0
            or type(self.format_version) is not int
            or self.format_version != 1
        ):
            raise TranscriptPublicationError()


@dataclass(frozen=True)
class NormalizedTranscriptPublication:
    id: str
    identity: TranscriptIdentity
    language: str
    transcript_revision: str
    document: TranscriptDocumentReference


def _insert(db, model):
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        return sqlite_insert(model)
    if dialect == "postgresql":
        return pg_insert(model)
    raise TranscriptPublicationError("audiobook.transcript.unsupported_database")


async def persist_transcript_document(
    db, prepared: PreparedTranscriptDocument
) -> TranscriptDocumentReference:
    """Consume an admitted, codec-verified candidate, not arbitrary client JSON.

    The caller retains its raw-text memory charge through this write. Do not move
    canonical validation or a large encode/hash into this database transaction.
    A duplicate digest does not mutate an existing immutable document.
    """
    reference = TranscriptDocumentReference(
        prepared.id,
        prepared.size_bytes,
        prepared.segment_count,
        prepared.format_version,
    )
    await db.execute(
        _insert(db, Document)
        .values(
            id=reference.id,
            format_version=reference.format_version,
            content_json=prepared.content_json,
            size_bytes=reference.size_bytes,
            segment_count=reference.segment_count,
        )
        .on_conflict_do_nothing(index_elements=[Document.id])
    )
    if await _document_reference(db, reference.id) != reference:
        raise TranscriptPublicationError()
    return reference


async def _document_reference(db, document_id):
    row = (
        await db.execute(
            select(
                Document.id,
                Document.size_bytes,
                Document.segment_count,
                Document.format_version,
            ).where(Document.id == document_id)
        )
    ).one_or_none()
    if row is None:
        raise TranscriptPublicationError("audiobook.transcript.incomplete_publication")
    return TranscriptDocumentReference(*row)


def _publication_query():
    # No transcript text, legacy path, requester/job or provider metadata belongs
    # in this narrow binding/choice snapshot.
    return select(
        Publication.id,
        Publication.book_id,
        Publication.track_id,
        Publication.source_revision,
        Publication.language,
        Publication.transcript_revision,
        Publication.document_id,
        Publication.segment_count,
        Document.size_bytes,
        Document.segment_count.label("document_segments"),
        Document.format_version,
    ).outerjoin(Document, Document.id == Publication.document_id)


def _publication_snapshot(row):
    if row is None:
        return None
    if (
        row.segment_count != row.document_segments
        or not isinstance(row.transcript_revision, str)
        or _SHA256.fullmatch(row.transcript_revision) is None
        or not isinstance(row.language, str)
        or not 1 <= len(row.language) <= 35
    ):
        raise TranscriptPublicationError()
    # Converted historical publications may retain a pre-normalization revision;
    # do not require their public revision to equal the new document's digest.
    return NormalizedTranscriptPublication(
        row.id,
        TranscriptIdentity(row.book_id, row.track_id, row.source_revision),
        row.language,
        row.transcript_revision,
        TranscriptDocumentReference(
            row.document_id, row.size_bytes, row.document_segments, row.format_version
        ),
    )


async def publish_normalized_transcript(
    db,
    *,
    identity: TranscriptIdentity,
    language: str,
    document: TranscriptDocumentReference,
) -> NormalizedTranscriptPublication:
    """Bind prepared text to one verified domain source/chapter/language.

    This does not infer audio equality or choose the publication for any account.
    Imported defaults and generated results may both use this immutable binding;
    their evidence/default policy stays with the import/transcription owner.
    """
    if not isinstance(language, str) or not 1 <= len(language) <= 35:
        raise TranscriptPublicationError()
    if await _document_reference(db, document.id) != document:
        raise TranscriptPublicationError()
    scope = dict(
        book_id=identity.book_id,
        track_id=identity.track_id,
        source_revision=identity.source_revision,
        language=language,
        transcript_revision=document.id,
    )
    await db.execute(
        _insert(db, Publication)
        .values(
            id=uuid.uuid4().hex,
            **scope,
            document_id=document.id,
            storage_key=None,
            segment_count=document.segment_count,
        )
        .on_conflict_do_nothing(index_elements=list(scope))
    )
    row = (
        await db.execute(
            _publication_query().where(
                *(getattr(Publication, name) == value for name, value in scope.items())
            )
        )
    ).one()
    publication = _publication_snapshot(row)
    if publication.document != document:
        raise TranscriptPublicationError()
    return publication


def _selection_scope(user_id, identity):
    if not isinstance(user_id, str) or not user_id:
        raise TranscriptPublicationError()
    return dict(
        user_id=user_id,
        book_id=identity.book_id,
        track_id=identity.track_id,
        source_revision=identity.source_revision,
    )


async def selected_transcript(
    db, *, user_id: str, identity: TranscriptIdentity
) -> NormalizedTranscriptPublication | None:
    """Read only the exact private choice. Absence is not permission to use latest."""
    scope = _selection_scope(user_id, identity)
    row = (
        await db.execute(
            _publication_query()
            .join(Selection, Selection.publication_id == Publication.id)
            .where(*(getattr(Selection, key) == value for key, value in scope.items()))
        )
    ).one_or_none()
    publication = _publication_snapshot(row)
    if publication is not None and publication.identity != identity:
        raise TranscriptPublicationError()
    return publication


async def get_normalized_transcript_publication(
    db, *, publication_id: str, identity: TranscriptIdentity
) -> NormalizedTranscriptPublication:
    """Read one fixed domain default, never the latest publication or its text."""
    row = (
        await db.execute(_publication_query().where(Publication.id == publication_id))
    ).one_or_none()
    publication = _publication_snapshot(row)
    if publication is None or publication.identity != identity:
        raise TranscriptPublicationError("audiobook.transcript.incomplete_publication")
    return publication


async def _require_publication(db, publication):
    row = (
        await db.execute(_publication_query().where(Publication.id == publication.id))
    ).one_or_none()
    if _publication_snapshot(row) != publication:
        raise TranscriptPublicationError("audiobook.transcript.incomplete_publication")


async def ensure_transcript_selection(
    db, *, user_id: str, default: NormalizedTranscriptPublication
) -> NormalizedTranscriptPublication:
    """Initialize from an explicit fixed default; never reset a retained choice."""
    await _require_publication(db, default)
    scope = _selection_scope(user_id, default.identity)
    await db.execute(
        _insert(db, Selection)
        .values(**scope, publication_id=default.id, language=default.language)
        .on_conflict_do_nothing(index_elements=list(scope))
    )
    selected = await selected_transcript(db, user_id=user_id, identity=default.identity)
    if selected is None:
        raise TranscriptPublicationError()
    return selected


async def replace_transcript_selection(
    db,
    *,
    user_id: str,
    publication: NormalizedTranscriptPublication,
    expected_publication_id: str | None,
) -> NormalizedTranscriptPublication:
    """Apply one account's explicit choice with a basis, including ASR completion.

    A stale completion cannot overwrite a more recent choice. Replay of the same
    completed choice is harmless, and other accounts/source revisions are untouched.
    """
    await _require_publication(db, publication)
    scope = _selection_scope(user_id, publication.identity)
    if expected_publication_id is None:
        await db.execute(
            _insert(db, Selection)
            .values(
                **scope, publication_id=publication.id, language=publication.language
            )
            .on_conflict_do_nothing(index_elements=list(scope))
        )
    else:
        await db.execute(
            update(Selection)
            .where(
                *(getattr(Selection, key) == value for key, value in scope.items()),
                Selection.publication_id == expected_publication_id,
                Selection.publication_id != publication.id,
            )
            .values(
                publication_id=publication.id,
                language=publication.language,
                updated_at=utc_now(),
            )
        )
    selected = await selected_transcript(
        db, user_id=user_id, identity=publication.identity
    )
    if selected != publication:
        raise TranscriptPublicationError("audiobook.transcript.selection_changed")
    return selected
