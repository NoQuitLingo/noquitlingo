"""Explicit account choices over existing normalized chapter publications.

Metadata-only SQL; no discovery, ASR, provider work, text hydration or publication.
A current private entry/subscription and exact source/language are always required.
Read lists do not initialize defaults or select the newest shared result.
"""

from dataclasses import dataclass

from sqlalchemy import or_, select

from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_orm import AudiobookPreparedTranscript as Publication
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
)
from app.models.content.audiobook_transcript_selection_schemas import (
    AudiobookTranscriptChoice,
    AudiobookTranscriptChoicesResponse,
    AudiobookTranscriptSelectionRequest,
    AudiobookTranscriptSelectionResponse,
)
from app.models.content.content_orm import SourceItemUnit
from app.services.content.audiobook.audiobook_access import (
    lock_local_audiobook_publication,
    require_local_audiobook_access,
)
from app.services.content.audiobook.audiobook_identity import is_rss_audiobook_book_id
from app.services.content.audiobook.managed_audiobook_bundle import (
    resolve_audiobook_bundle,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptIdentity,
    TranscriptPublicationError,
    get_normalized_transcript_publication,
    replace_transcript_selection,
)
from app.services.content.audiobook.rss_transcripts import resolve_rss_transcript
from app.services.content.audiobook.transcription_tasks import (
    finish_transcription_phase,
)
from app.services.core.observability import ApplicationError


def _missing():
    return ApplicationError(
        code="audiobook.transcript.not_found",
        status_code=404,
        safe_message="This transcript is unavailable. Refresh the chapter and try again.",
        headers={"Cache-Control": "private, no-store"},
    )


def _changed():
    return ApplicationError(
        code="audiobook.transcript.selection_changed",
        status_code=409,
        safe_message="This chapter or your transcript choice has changed. Refresh before choosing again.",
        headers={"Cache-Control": "private, no-store"},
    )


@dataclass(frozen=True)
class _Scope:
    identity: TranscriptIdentity
    language: str
    selected_id: str | None
    default_id: str | None


async def _admit(db, *, user_id, book_id, track_id, lock=False):
    if is_rss_audiobook_book_id(book_id):
        read = await resolve_rss_transcript(
            db, user_id=user_id, book_id=book_id, track_id=track_id, lock=lock
        )
        return _Scope(
            read.identity, read.language, read.choice.id if read.choice else None, None
        )
    # Admit before even looking up an ordinal. A foreign ID cannot probe units.
    item_id = await require_local_audiobook_access(db, user_id=user_id, book_id=book_id)
    index = await db.scalar(
        select(SourceItemUnit.unit_index).where(
            SourceItemUnit.source_item_id == item_id,
            SourceItemUnit.source_type == "audiobook",
            SourceItemUnit.status == "active",
            SourceItemUnit.detail_json["track_id"].as_string() == track_id,
        )
    )
    if index is None:
        raise _missing()
    if lock:
        await lock_local_audiobook_publication(
            db, user_id=user_id, book_id=book_id, track_index=index
        )
    read = await resolve_audiobook_bundle(
        db, user_id=user_id, book_id=book_id, track_index=index
    )
    if read is None:
        raise _missing()  # A legacy file/path is not a normalized choice.
    return _Scope(
        TranscriptIdentity(book_id, track_id, read.media.directory.revision),
        read.default.language if read.default else "und",
        read.selected.id if read.selected else None,
        read.default.id if read.default else None,
    )


def _choices(scope):
    identity = scope.identity
    return (
        select(
            Publication.id.label("publication_id"),
            Publication.transcript_revision,
            Publication.language,
            Publication.segment_count,
            Publication.created_at,
        )
        .join(Document, Document.id == Publication.document_id)
        .where(
            Publication.book_id == identity.book_id,
            Publication.track_id == identity.track_id,
            Publication.source_revision == identity.source_revision,
            Publication.language == scope.language,
            Document.format_version == 1,
            Document.size_bytes > 0,
            Document.segment_count == Publication.segment_count,
        )
    )


def _choice(row):
    return AudiobookTranscriptChoice.model_validate(dict(row._mapping))


async def list_transcript_choices(
    sessions,
    *,
    user_id: str,
    book_id: str,
    track_id: str,
    after: str | None = None,
    limit: int = 20,
) -> AudiobookTranscriptChoicesResponse:
    if type(limit) is not int or not 1 <= limit <= 50:
        raise ValueError("Invalid transcript choice page")

    async def phase():
        async with sessions() as db:
            scope = await _admit(
                db, user_id=user_id, book_id=book_id, track_id=track_id
            )
            query = _choices(scope)
            if after is not None:
                # Cursor is just one public publication ID, constrained to this
                # admitted scope. No opaque client timestamps or offset scans.
                cursor = (
                    await db.execute(query.where(Publication.id == after))
                ).one_or_none()
                if cursor is None:
                    raise _changed()
                query = query.where(
                    or_(
                        Publication.created_at < cursor.created_at,
                        (Publication.created_at == cursor.created_at)
                        & (Publication.id < after),
                    )
                )
            rows = (
                await db.execute(
                    query.order_by(
                        Publication.created_at.desc(),
                        Publication.id.desc(),
                    ).limit(limit + 1)
                )
            ).all()
            return AudiobookTranscriptChoicesResponse(
                book_id=book_id,
                track_id=track_id,
                source_revision=scope.identity.source_revision,
                selected_publication_id=scope.selected_id,
                default_publication_id=scope.default_id,
                items=[_choice(row) for row in rows[:limit]],
                next_cursor=rows[limit - 1].publication_id
                if len(rows) > limit
                else None,
            )

    return await _owned(phase())


async def select_transcript(
    sessions,
    *,
    user_id: str,
    book_id: str,
    track_id: str,
    payload: AudiobookTranscriptSelectionRequest,
) -> AudiobookTranscriptSelectionResponse:
    async def phase():
        async with sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            scope = await _admit(
                db, user_id=user_id, book_id=book_id, track_id=track_id, lock=True
            )
            if scope.identity.source_revision != payload.source_revision:
                raise _changed()
            row = (
                await db.execute(
                    _choices(scope).where(Publication.id == payload.publication_id)
                )
            ).one_or_none()
            if row is None:
                raise _missing()
            publication = await get_normalized_transcript_publication(
                db, publication_id=payload.publication_id, identity=scope.identity
            )
            await replace_transcript_selection(
                db,
                user_id=user_id,
                publication=publication,
                expected_publication_id=payload.expected_publication_id,
            )
            result = AudiobookTranscriptSelectionResponse(
                book_id=book_id,
                track_id=track_id,
                source_revision=scope.identity.source_revision,
                selected=_choice(row),
            )
            await db.commit()
            return result

    return await _owned(phase())


async def _owned(phase):
    try:
        # Own checkout+transaction+exit, including caller cancellation. Only the
        # requester changes; a late ASR completion observes this existing CAS.
        return await finish_transcription_phase(phase)
    except FileNotFoundError:
        raise _missing() from None
    except TranscriptPublicationError as exc:
        if exc.code == "audiobook.transcript.selection_changed":
            raise _changed() from None
        raise ApplicationError(
            code="audiobook.transcript.integrity_failed",
            status_code=502,
            safe_message="This transcript is unavailable. Refresh the chapter and try again.",
            headers={"Cache-Control": "private, no-store"},
        ) from None
