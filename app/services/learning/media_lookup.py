"""Admit player lookups against the transcript, not the recording's checksum."""

import json
import re
from types import SimpleNamespace

from cachetools import LRUCache
from fastapi import HTTPException
from sqlalchemy import JSON, case, cast, column, func, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.language_core import normalize_tag, resolve_content_language
from app.models.content.audiobook_transcript_orm import AudiobookTranscriptDocument
from app.models.content.podcast_orm import PodcastEpisode
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.audiobook.audiobook_access import (
    indexed_audiobook_access_clause,
    lock_local_audiobook_publication,
)
from app.services.content.audiobook.audiobook_identity import (
    is_audiobook_track_id,
    is_rss_audiobook_book_id,
)
from app.services.content.audiobook.feed_module import AudiobookFeedModuleError
from app.services.content.audiobook.managed_audiobook_bundle import (
    resolve_audiobook_bundle,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
)
from app.services.content.audiobook.rss_transcripts import resolve_rss_transcript
from app.services.content.media_language import (
    podcast_language,
    subtitle_language,
    subtitle_sample_indices,
)

# Only immutable text decisions, never membership, selections, or transcript bodies.
_document_languages = LRUCache(maxsize=1024)


def _changed() -> HTTPException:
    return HTTPException(409, "learning_source_revision_conflict")


def _cues(db: AsyncSession, segments):
    """Expand once in SQL; only bounded samples cross the driver boundary."""
    value = column("value", JSON)
    if db.get_bind().dialect.name == "sqlite":
        cues = func.json_each(segments).table_valued("key", value)
        return cues, cues.c.key
    cues = (
        func.json_array_elements(segments)
        .table_valued(value, with_ordinality="ordinal")
        .render_derived()
    )
    return cues, cues.c.ordinal - 1


async def _document_language(
    db: AsyncSession, document: TranscriptDocumentReference
) -> str:
    if document.id in _document_languages:
        return _document_languages[document.id]
    body = AudiobookTranscriptDocument.content_json
    segments = (
        func.json_extract(body, "$.segments")
        if db.get_bind().dialect.name == "sqlite"
        else cast(body, JSON)["segments"]
    )
    cues, index = _cues(db, segments)
    rows = await db.scalars(
        select(func.substr(cues.c.value["text"].as_string(), 1, 8192))
        .select_from(AudiobookTranscriptDocument)
        .join(cues, true())
        .where(
            AudiobookTranscriptDocument.id == document.id,
            index.in_(subtitle_sample_indices(document.segment_count)),
        )
        .order_by(index)
    )
    # Like bundle_streaming._blocks, skip cues over the encoded byte limit.
    samples = [
        text[:512]
        for text in rows
        if len(json.dumps(text, ensure_ascii=False).encode()) <= 8192
    ]
    language = subtitle_language(document.id, language=None, samples=samples)[
        "content_language"
    ]
    _document_languages[document.id] = language
    return language


async def audiobook_lookup_language(
    db: AsyncSession, *, user_id: str, track_id: str, revision: str
) -> str:
    if not is_audiobook_track_id(track_id):
        raise _changed()
    row = (
        await db.execute(
            select(SourceItem.item_id, SourceItemUnit.unit_index)
            .select_from(SourceItemUnit)
            .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(
                indexed_audiobook_access_clause(user_id),
                ContentSource.status == "active",
                SourceItem.status == "active",
                SourceItemUnit.status == "active",
                SourceItemUnit.source_type == "audiobook",
                SourceItemUnit.detail_json["track_id"].as_string() == track_id,
            )
        )
    ).one_or_none()
    if row is None:
        raise _changed()
    book_id, index = row
    try:
        if is_rss_audiobook_book_id(book_id):
            read = await resolve_rss_transcript(
                db, user_id=user_id, book_id=book_id, track_id=track_id, lock=True
            )
        else:
            await lock_local_audiobook_publication(
                db, user_id=user_id, book_id=book_id, track_index=index
            )
            read = await resolve_audiobook_bundle(
                db, user_id=user_id, book_id=book_id, track_index=index
            )
    except (FileNotFoundError, AudiobookFeedModuleError):
        raise _changed() from None
    # An unconverted filesystem chapter is not a selected SQL publication.
    selected = read.selected if read else None
    if (
        not selected
        or selected.identity.track_id != track_id
        or selected.transcript_revision != revision
    ):
        raise _changed()
    language = normalize_tag(selected.language)
    if language != "und":
        return language
    return await _document_language(db, selected.document)


async def podcast_lookup_language(
    db: AsyncSession, episode_id: str, revision: str, context_sentence: str | None
) -> str:
    if (
        not re.fullmatch(r"[1-9][0-9]{0,9}", episode_id)
        or int(episode_id) > 2_147_483_647
    ):
        raise _changed()
    # Recent clips are independent, unsaved 15s captures, even on an episode
    # with no published transcript. newLocalEvidenceId emits a UUIDv8, disjoint
    # from server transcript revisions (64 hex digits or 'legacy'). Never fall
    # back to capture semantics after a publication mismatch.
    if re.fullmatch(
        r"[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", revision
    ):
        if (
            not context_sentence
            or not context_sentence.strip()
            or len(context_sentence) > 600
        ):
            raise _changed()
        episode = await db.scalar(
            select(PodcastEpisode.id)
            .where(PodcastEpisode.id == int(episode_id))
            .with_for_update(read=True)
        )
        if episode is None:
            raise _changed()
        return resolve_content_language(text=context_sentence).content_language
    # As in the player, episodes are public; the transcript is the last
    # publication, independent of any running replacement transcription job.
    segments = PodcastEpisode.transcript_segments
    length = func.json_array_length(segments)
    if db.get_bind().dialect.name == "postgresql":
        length = case((func.json_typeof(segments) == "array", length))
    current = (
        PodcastEpisode.id == int(episode_id),
        PodcastEpisode.transcript_revision == revision,
    )
    count = await db.scalar(select(length).where(*current).with_for_update(read=True))
    if not count:
        raise _changed()
    cues, index = _cues(db, segments)
    rows = await db.execute(
        select(
            func.substr(cues.c.value["text"].as_string(), 1, 512).label("text"),
            func.substr(cues.c.value["language"].as_string(), 1, 64).label("language"),
        )
        .select_from(PodcastEpisode)
        .join(cues, true())
        .where(*current, index.in_(subtitle_sample_indices(count)))
        .order_by(index)
    )
    episode = SimpleNamespace(
        transcript_revision=revision,
        transcript_segments=[dict(row) for row in rows.mappings()],
    )
    return podcast_language(episode)["content_language"]
