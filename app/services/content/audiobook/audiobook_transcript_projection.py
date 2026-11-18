"""Batched, text-free transcript readiness for already-admitted local books.

Private selections override only their exact chapter/source scope. Imported
metadata remains immutable; neither another account nor the newest publication
may make a chapter ready. This projection grants no media/transcript access.
"""

from datetime import timedelta

from sqlalchemy import and_, case, func, or_, select

from app.core.datetime_utils import utc_now
from app.models.content.audiobook_orm import (
    AudiobookPreparedTranscript as Transcript,
    AudiobookTranscriptionJob as Job,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument as Document,
    AudiobookTranscriptSelection as Selection,
)
from app.models.content.content_orm import SourceItem, SourceItemUnit as Unit
from app.models.content.content_publication_orm import (
    ContentPublication as Publication,
    ContentPublicationUnit as PublishedUnit,
)
from app.services.content.audiobook.audiobook_identity import (
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.audiobook_transcription_policy import LEASE_SECONDS


def _managed_items(item_ids):
    # Match the reader's managed-evidence rule. Missing/incomplete publications
    # must not turn old shared detail_json flags back into transcript authority.
    return select(SourceItem.id).where(
        SourceItem.id.in_(item_ids),
        or_(
            func.coalesce(SourceItem.detail_json["storage_mode"].as_string(), "") != "",
            select(Publication.id)
            .where(Publication.source_item_id == SourceItem.id)
            .correlate(SourceItem)
            .exists(),
            select(Unit.id)
            .where(
                Unit.source_item_id == SourceItem.id,
                Unit.detail_json["package_fingerprint"].as_string().is_not(None),
            )
            .correlate(SourceItem)
            .exists(),
        ),
    )


def _unit_status_query(item_ids, user_id, *, include_jobs=False):
    track_id = Unit.detail_json["track_id"].as_string()
    default_id = Unit.detail_json["imported_transcript_publication_id"].as_string()
    has_original = Unit.detail_json["has_subtitles"].as_boolean()
    selected_id = (
        select(Selection.publication_id)
        .where(
            Selection.user_id == user_id,
            Selection.book_id == SourceItem.item_id,
            Selection.track_id == track_id,
            Selection.source_revision == Publication.revision,
        )
        .correlate(SourceItem, Unit, Publication)
        .scalar_subquery()
    )

    def present(publication_id):
        # Only immutable metadata is read: empty present documents are valid,
        # but a legacy path-only publication is not normalized readiness.
        return (
            select(Transcript.id)
            .join(Document, Document.id == Transcript.document_id)
            .where(
                Transcript.id == publication_id,
                Transcript.book_id == SourceItem.item_id,
                Transcript.track_id == track_id,
                Transcript.source_revision == Publication.revision,
                Transcript.segment_count == Document.segment_count,
                Document.format_version == 1,
                Document.size_bytes > 0,
            )
            .correlate(SourceItem, Unit, Publication)
            .exists()
        )

    chosen = func.coalesce(selected_id, default_id)
    valid_source = and_(
        Publication.id.is_not(None),
        SourceItem.checksum == Publication.revision,
        PublishedUnit.source_id.is_not(None),
        Unit.detail_json["package_fingerprint"].as_string() == Publication.revision,
        Unit.detail_json["normalized_transcript_version"].as_integer() == 1,
    )
    valid_text = and_(
        valid_source,
        or_(
            and_(has_original.is_(False), default_id.is_(None)),
            and_(has_original.is_(True), present(default_id)),
        ),
        present(chosen),
    )
    without_text = "none"
    if include_jobs:
        # One narrow correlated lookup per SQL row, never a per-track round trip.
        # A completed job alone is not text authority. Expiry is projected only;
        # this read must not mutate job state or hydrate private job diagnostics.
        latest_job = (
            select(
                case(
                    (
                        and_(
                            Job.status.in_(("queued", "running")),
                            Job.updated_at
                            < utc_now() - timedelta(seconds=LEASE_SECONDS),
                        ),
                        "failed",
                    ),
                    (Job.status == "queued", "queued"),
                    (Job.status == "running", "generating"),
                    (Job.status == "failed", "failed"),
                    else_="none",
                )
            )
            .where(
                Job.user_id == user_id,
                Job.book_id == SourceItem.item_id,
                Job.track_id == track_id,
                Job.media_revision == Publication.revision,
                Job.source_kind == "managed",
            )
            .order_by(Job.created_at.desc(), Job.id.desc())
            .limit(1)
            .correlate(SourceItem, Unit, Publication)
            .scalar_subquery()
        )
        without_text = case(
            (valid_source, func.coalesce(latest_job, "none")), else_="none"
        )
    return (
        select(
            SourceItem.id,
            SourceItem.item_id,
            Unit.unit_index,
            track_id.label("track_id"),
            case(
                (
                    valid_text,
                    case(
                        (
                            chosen == default_id,
                            case(
                                (
                                    Unit.detail_json[
                                        "imported_transcript_status"
                                    ].as_string()
                                    == "completed",
                                    "completed",
                                ),
                                else_="has_original",
                            ),
                        ),
                        else_="completed",
                    ),
                ),
                else_=without_text,
            ).label("transcript_status"),
        )
        .select_from(SourceItem)
        .join(Unit, Unit.source_item_id == SourceItem.id)
        .outerjoin(
            Publication,
            and_(
                Publication.source_item_id == SourceItem.id,
                Publication.kind == "audiobook",
                Publication.state == "active",
            ),
        )
        .outerjoin(
            PublishedUnit,
            and_(
                PublishedUnit.publication_id == Publication.id,
                PublishedUnit.source_id == Unit.source_id,
                PublishedUnit.unit_index == Unit.unit_index,
            ),
        )
        .where(
            SourceItem.id.in_(item_ids),
            Unit.source_type == "audiobook",
            Unit.status == "active",
        )
    )


async def managed_transcript_statuses(db, *, user_id, item_ids, include_jobs=False):
    """Return managed item -> track/status maps; omitted items are genuinely legacy.

    The caller first admits its catalog page. Fixed-size ID batches and a closed
    streaming cursor avoid per-book/per-track queries or text hydration. No
    selection is initialized and no import metadata is changed by a catalog read.
    Only book chapters opt into own current-source job status when text is absent.
    """
    result = {}
    item_ids = list(item_ids)
    for offset in range(0, len(item_ids), 200):
        managed = list(
            await db.scalars(_managed_items(item_ids[offset : offset + 200]))
        )
        result.update((item_id, {}) for item_id in managed)
        if not managed:
            continue
        rows = await db.stream(
            _unit_status_query(
                managed, user_id, include_jobs=include_jobs
            ).execution_options(yield_per=128)
        )
        try:
            async for row in rows:
                status = row.transcript_status
                if row.track_id != build_local_audiobook_track_id(
                    row.item_id, row.unit_index
                ):
                    status = "none"
                result[row.id][row.unit_index] = status
        finally:
            await rows.close()
    return result
