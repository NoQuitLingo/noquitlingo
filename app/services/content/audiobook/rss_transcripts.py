"""Private RSS transcript admission, metadata projection and bounded JSON reads.

RSS source revisions are publisher hints, not verified recording identities.
Normal reads use only the requesting subscriber's retained normalized choice.
Legacy paths are deliberately neither opened nor selected by this owner.
"""

from collections.abc import Sequence
from contextlib import AsyncExitStack
from dataclasses import dataclass
from datetime import timedelta
import hashlib
import json

from app.services.content.core.local_retention import local_retention_headers
from app.services.content.core.retained_json import retained_json_key

from sqlalchemy import and_, func, or_, select

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.content.audiobook_orm import (
    AudiobookFeed,
    AudiobookPreparedTranscript as Publication,
    AudiobookSubscription,
    AudiobookTranscriptionJob as Job,
)
from app.models.content.audiobook_schemas import AudiobookTrackTranscriptResponse
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptSelection as Selection,
)
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.services.content.audiobook.audiobook_transcription_policy import LEASE_SECONDS
from app.services.content.audiobook.feed_module import (
    AudiobookFeedModuleError,
    RssAudiobookTrackSource,
)
from app.services.content.audiobook.metadata_reads import (
    RssBookMetadata,
    RssChapterMetadata,
    rss_detail_value,
)
from app.services.content.audiobook.normalized_transcripts import (
    NormalizedTranscriptPublication,
    TranscriptIdentity,
    TranscriptPublicationError,
    get_normalized_transcript_publication,
    selected_transcript,
)
from app.services.content.audiobook.transcript_document import InvalidTranscriptDocument
from app.services.content.audiobook.transcript_preparation import PreparedTranscriptFile
from app.services.content.audiobook.transcript_read import spool_transcript_document
from app.services.content.audiobook.transcript_spans import iter_transcript_cue_spans
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _storage_error,
)
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError

_CHUNK = 64 * 1024
_DOCUMENT_PREFIX = b'{"format_version":1,"segments":'


def rss_language(value):
    return (value or "und").strip()[:35] or "und"


def rss_changed():
    return ApplicationError(
        code="audiobook.chapter.changed",
        status_code=409,
        safe_message="This chapter has changed. Refresh its source before continuing.",
        headers={"Cache-Control": "private, no-store"},
    )


async def resolve_rss_track(db, *, user_id, book_id, track_id, lock=False):
    """SQL-only source plus membership incarnation; lock item, unit, subscription.

    No job lock is taken here. The final ASR writer takes it after this fence.
    Subscription reincarnation matters: unsubscribe/resubscribe is not permission
    for a job accepted under the old subscription to change the new one.
    """
    query = (
        select(
            SourceItem.id,
            rss_detail_value(SourceItem.detail_json, "language").label("language"),
        )
        .select_from(SourceItem)
        .join(AudiobookFeed, AudiobookFeed.source_item_id == SourceItem.id)
        .join(AudiobookSubscription, AudiobookSubscription.feed_id == AudiobookFeed.id)
        .where(
            AudiobookSubscription.user_id == user_id,
            AudiobookFeed.status == "active",
            SourceItem.item_id == book_id,
            SourceItem.status == "active",
        )
    )
    if lock:
        query = query.with_for_update(of=SourceItem).execution_options(
            populate_existing=True
        )
    item = (await db.execute(query)).one_or_none()
    if item is None:
        raise AudiobookFeedModuleError(
            "audiobook_not_found", "Audiobook not found.", status_code=404
        )
    query = select(
        SourceItemUnit.id,
        SourceItemUnit.unit_index,
        SourceItemUnit.title,
        SourceItemUnit.status,
        *(
            rss_detail_value(SourceItemUnit.detail_json, name).label(name)
            for name in (
                "track_id",
                "enclosure_url",
                "enclosure_identity",
                "media_revision",
                "file_size_bytes",
                "mime_type",
            )
        ),
    ).where(
        SourceItemUnit.source_item_id == item.id,
        SourceItemUnit.source_type == "audiobook",
        SourceItemUnit.detail_json["track_id"].as_string() == track_id,
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    unit = (await db.execute(query)).one_or_none()
    query = (
        select(AudiobookSubscription)
        .join(AudiobookFeed, AudiobookFeed.id == AudiobookSubscription.feed_id)
        .where(
            AudiobookFeed.source_item_id == item.id,
            AudiobookSubscription.user_id == user_id,
        )
    )
    if lock:
        query = query.with_for_update(of=AudiobookSubscription).execution_options(
            populate_existing=True
        )
    membership = await db.scalar(query)
    if membership is None:
        raise AudiobookFeedModuleError(
            "audiobook_not_found", "Audiobook not found.", status_code=404
        )
    if unit is None or not all(
        isinstance(value, str)
        for value in (unit.enclosure_url, unit.enclosure_identity)
    ):
        raise AudiobookFeedModuleError(
            "audiobook_chapter_not_found",
            "Audiobook chapter not found.",
            status_code=404,
        )
    source = RssAudiobookTrackSource(
        book_id=book_id,
        track_id=track_id,
        track_index=unit.unit_index,
        title=unit.title,
        enclosure_url=unit.enclosure_url,
        enclosure_identity=unit.enclosure_identity,
        media_revision=unit.media_revision,
        content_length=unit.file_size_bytes,
        content_type=unit.mime_type,
        availability="available" if unit.status == "active" else "removed",
        language=item.language,
    )
    return source, (
        item.id,
        unit.id,
        membership.id,
        ensure_utc_datetime(membership.created_at),
    )


@dataclass(frozen=True)
class RssTranscriptRead:
    source: RssAudiobookTrackSource
    membership: tuple
    choice: NormalizedTranscriptPublication | None

    @property
    def identity(self):
        return TranscriptIdentity(
            self.source.book_id, self.source.track_id, self.source.media_revision
        )

    @property
    def language(self):
        return rss_language(self.source.language)

    @property
    def selected(self):
        return (
            self.choice
            if self.choice is not None and self.choice.language == self.language
            else None
        )


async def resolve_rss_transcript(db, *, user_id, book_id, track_id, lock=False):
    source, membership = await resolve_rss_track(
        db, user_id=user_id, book_id=book_id, track_id=track_id, lock=lock
    )
    if source.availability != "available":
        raise AudiobookFeedModuleError(
            "audiobook_chapter_removed",
            "This chapter is no longer available from the feed.",
            status_code=410,
        )
    if source.media_revision is None:
        raise rss_changed()
    choice = await selected_transcript(
        db,
        user_id=user_id,
        identity=TranscriptIdentity(book_id, track_id, source.media_revision),
    )
    return RssTranscriptRead(source, membership, choice)


async def reusable_rss_transcript(db, read):
    """Only explicit requests may reuse this exact chapter/revision/language.

    Historical path-only publications and other RSS chapters cannot match. This
    is contextual reuse, never GeneratedTranscript server-verified audio evidence.
    """
    publication_id = await db.scalar(
        select(Publication.id)
        .where(
            Publication.book_id == read.identity.book_id,
            Publication.track_id == read.identity.track_id,
            Publication.source_revision == read.identity.source_revision,
            Publication.language == read.language,
            Publication.document_id.is_not(None),
        )
        .order_by(Publication.created_at.desc(), Publication.id.desc())
        .limit(1)
    )
    if publication_id is None:
        return None
    return await get_normalized_transcript_publication(
        db, publication_id=publication_id, identity=read.identity
    )


def transcript_status(selected, job):
    if selected is not None:
        return "ready"  # An empty PRESENT document is ready, too.
    return {"queued": "queued", "running": "generating", "failed": "failed"}.get(
        job.status if job else None, "missing"
    )


def _selected_publication_matches():
    return (
        Publication.id == Selection.publication_id,
        Publication.book_id == Selection.book_id,
        Publication.track_id == Selection.track_id,
        Publication.source_revision == Selection.source_revision,
    )


async def rss_transcript_ready_items(db, *, user_id, items: Sequence[RssBookMetadata]):
    """Shelf readiness projects only item IDs, not every chapter or any text."""
    if not items:
        return set()
    return set(
        await db.scalars(
            select(SourceItemUnit.source_item_id)
            .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
            .join(
                Selection,
                and_(
                    Selection.user_id == user_id,
                    Selection.book_id == SourceItem.item_id,
                    Selection.track_id
                    == SourceItemUnit.detail_json["track_id"].as_string(),
                    Selection.source_revision
                    == SourceItemUnit.detail_json["media_revision"].as_string(),
                ),
            )
            .join(Publication, and_(*_selected_publication_matches()))
            .join(Document, Document.id == Publication.document_id)
            .where(
                SourceItemUnit.status == "active",
                Document.format_version == 1,
                Document.size_bytes > 0,
                Document.segment_count == Publication.segment_count,
                or_(
                    *(
                        and_(
                            SourceItem.id == item.id,
                            Publication.language == rss_language(item.language),
                        )
                        for item in items
                    )
                ),
            )
            .distinct()
        )
    )


async def rss_transcript_statuses(
    db,
    *,
    user_id,
    items: Sequence[RssBookMetadata],
    units: Sequence[RssChapterMetadata],
):
    """Batched SQL metadata only. Shared shelves never store personal ASR state."""
    books = {item.id: item for item in items}
    scopes = {
        (
            books[unit.source_item_id].book_id,
            unit.track_id,
            unit.media_revision,
        ): unit
        for unit in units
        if unit.status == "active"
    }
    statuses = {unit.id: "missing" for unit in units}
    if not scopes:
        return statuses
    book_ids = [item.book_id for item in items]
    rows = await db.execute(
        select(
            Selection.book_id,
            Selection.track_id,
            Selection.source_revision,
            Publication.language,
        )
        .join(Publication, and_(*_selected_publication_matches()))
        .join(Document, Document.id == Publication.document_id)
        .where(
            Selection.user_id == user_id,
            Selection.book_id.in_(book_ids),
            Document.format_version == 1,
            Document.size_bytes > 0,
            Document.segment_count == Publication.segment_count,
        )
    )
    for book, track, revision, language in rows:
        unit = scopes.get((book, track, revision))
        if unit is not None and language == rss_language(
            books[unit.source_item_id].language
        ):
            statuses[unit.id] = "ready"
    latest = (
        select(
            Job.book_id,
            Job.track_id,
            Job.media_revision,
            Job.status,
            Job.updated_at,
            func.row_number()
            .over(
                partition_by=(Job.book_id, Job.track_id, Job.media_revision),
                order_by=(Job.created_at.desc(), Job.id.desc()),
            )
            .label("rank"),
        )
        .where(
            Job.user_id == user_id, Job.source_kind == "rss", Job.book_id.in_(book_ids)
        )
        .subquery()
    )
    for row in await db.execute(select(latest).where(latest.c.rank == 1)):
        unit = scopes.get((row.book_id, row.track_id, row.media_revision))
        if unit is not None and statuses[unit.id] != "ready":
            status = row.status
            if status in {"queued", "running"} and ensure_utc_datetime(
                row.updated_at
            ) < utc_now() - timedelta(seconds=LEASE_SECONDS):
                status = "failed"
            statuses[unit.id] = {
                "queued": "queued",
                "running": "generating",
                "failed": "failed",
            }.get(status, "missing")
    return statuses


def _validate(prepared):
    for _span in iter_transcript_cue_spans(prepared):
        pass  # Exhaust schema/digest/EOF validation before emitting headers.


class _RssTranscriptBody:
    def __init__(self, owner, read, job, user_id, retained_result=False):
        self.owner, self.read, self.job, self.user_id = owner, read, job, user_id
        self.retained_result = retained_result
        self.owners = AsyncExitStack()
        self.response = None
        self.iterator = self._bytes()

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await anext(self.iterator)

    async def aclose(self):
        try:
            try:
                await self.iterator.aclose()
            finally:
                await self.owners.aclose()
        finally:
            self.response = None

    async def _bytes(self):
        files = self.owner.files
        try:
            self.owners.enter_context(files.read_cache.reserve(1024 * 1024))
            selected = self.read.selected
            source = None
            remaining = 2
            if selected is not None:
                if files.workspaces is None:
                    raise StorageError("storage.workspace_unconfigured")
                document = selected.document
                workspace = await self.owners.enter_async_context(
                    files.workspaces.acquire(document.size_bytes)
                )
                path = workspace.root / "transcript.json"
                await spool_transcript_document(
                    files,
                    self.owner.sessions,
                    document,
                    path,
                    maximum=document.size_bytes,
                )
                prepared = PreparedTranscriptFile(
                    path,
                    document.id,
                    document.size_bytes,
                    document.segment_count,
                    document.format_version,
                )
                await files.work.run(_validate, prepared)
                source = await self.owners.enter_async_context(
                    files.work.resource(
                        path.open,
                        "rb",
                        buffering=0,
                        close=lambda stream: stream.close(),
                    )
                )
                await files.work.run(source.seek, len(_DOCUMENT_PREFIX))
                remaining = document.size_bytes - len(_DOCUMENT_PREFIX) - 1
            # Re-read only the requesting job and re-admit the exact choice/source
            # after ALL file/queue work. No await occurs before the first yield.
            current, job = await self.owner.status(self.read, user_id=self.user_id)
            from app.language_core import normalize_tag

            metadata = AudiobookTrackTranscriptResponse(
                content_language=normalize_tag(selected.language if selected else None),
                audio_language=normalize_tag(current.source.language),
                track_id=current.source.track_id,
                source_revision=current.source.media_revision,
                transcript_revision=selected.transcript_revision if selected else None,
                status="ready"
                if self.retained_result and selected
                else transcript_status(selected, job),
                job=None if self.retained_result and selected else job,
            ).model_dump(mode="json", exclude={"segments"})
            if self.retained_result and selected:
                revision = (
                    f"{current.source.media_revision}:{selected.transcript_revision}"
                )
                key = retained_json_key(
                    "audiobook-transcript",
                    f"{current.source.book_id}/{current.source.track_id}",
                )
                self.response.headers.update(
                    local_retention_headers(key=key, revision=revision)
                )
                # The normalized document is validated above. This tuple binds the
                # content-only wire projection, independent from transient jobs.
                validator = hashlib.sha256(
                    f"{key}:{revision}:v2:{metadata['content_language']}:{metadata['audio_language']}".encode()
                ).hexdigest()
                self.response.headers["ETag"] = f'W/"{validator}"'
            prefix = (
                json.dumps(metadata, ensure_ascii=True, separators=(",", ":")).encode(
                    "ascii"
                )[:-1]
                + b',"segments":'
            )
            if len(prefix) > _CHUNK:
                raise StorageError("storage.integrity_failed")
            self.response.headers["Content-Length"] = str(len(prefix) + remaining + 1)
            yield prefix
            if source is None:
                yield b"[]"
            else:
                while remaining:
                    chunk = await files.work.run(source.read, min(_CHUNK, remaining))
                    if not isinstance(chunk, bytes) or not 0 < len(chunk) <= min(
                        _CHUNK, remaining
                    ):
                        raise StorageError("storage.integrity_failed")
                    remaining -= len(chunk)
                    yield chunk
            yield b"}"
        except AudiobookFeedModuleError as exc:
            raise ApplicationError(
                code=exc.code,
                status_code=exc.status_code,
                safe_message="Audiobook chapter is unavailable.",
                headers={"Cache-Control": "private, no-store"},
            ) from None
        except (TranscriptPublicationError, InvalidTranscriptDocument):
            raise _storage_error(StorageError("storage.integrity_failed")) from None
        except Exception as exc:
            raise _storage_error(exc) from None


def rss_transcript_response(owner, read, job, *, user_id, retained_result=False):
    body = _RssTranscriptBody(owner, read, job, user_id, retained_result)
    response = ManagedStreamingResponse(
        body,
        media_type="application/json",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Encoding": "identity",
            "Vary": "Authorization, X-NoQuitLingo-Local-Profile-ID, Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
        },
    )
    body.response = response
    return response
