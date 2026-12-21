"""Shared Podcast Clip response projection for online and retained sessions."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.content.transcript_timing import read_timed_spans
from app.models.learning.podcast_review_orm import (
    PodcastReviewClip,
    PodcastReviewSession,
)
from app.models.learning.podcast_review_schemas import (
    PodcastReviewClipResponse,
    PodcastReviewSessionResponse,
    PodcastReviewSessionItemResponse,
)


async def episode_labels(
    db: AsyncSession, episode_ids: set[int]
) -> dict[int, tuple[str, str | None]]:
    if not episode_ids:
        return {}
    rows = list(
        (
            await db.execute(
                select(PodcastEpisode.id, PodcastEpisode.title, PodcastFeed.title)
                .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
                .where(PodcastEpisode.id.in_(episode_ids))
            )
        ).all()
    )
    return {row[0]: (row[1], row[2]) for row in rows}


def clip_response(
    clip: PodcastReviewClip,
    *,
    title: str,
    source_title: str | None,
) -> PodcastReviewClipResponse:
    asset = clip.asset
    return PodcastReviewClipResponse(
        id=clip.id,
        learning_language=clip.learning_language,
        transcript_revision=clip.transcript_revision,
        episode_id=clip.episode_id,
        candidate_key=clip.candidate_key,
        title=title,
        source_title=source_title,
        start_seconds=clip.start_seconds,
        end_seconds=clip.end_seconds,
        duration_seconds=asset.duration_seconds
        if asset
        else clip.end_seconds - clip.start_seconds,
        transcript=clip.transcript,
        timed_spans=read_timed_spans(clip.timed_spans, clip.transcript),
        previous_context=clip.previous_context,
        next_context=clip.next_context,
        reasons=list(clip.reasons or []),
        is_manual=clip.is_manual,
        status=clip.status,  # type: ignore[arg-type]
        upload_error=clip.upload_error,
        asset_id=asset.id if asset else None,
        asset_sha256=asset.sha256 if asset else None,
        source_sha256=clip.source_sha256,
        asset_url=f"/api/podcast-review/assets/{asset.id}" if asset else None,
    )


async def session_response(
    db: AsyncSession, session: PodcastReviewSession
) -> PodcastReviewSessionResponse:
    labels = await episode_labels(
        db, {session_item.clip.episode_id for session_item in session.items}
    )
    current_position = next(
        (item.position for item in session.items if item.status == "pending"),
        len(session.items),
    )
    return PodcastReviewSessionResponse(
        id=session.id,
        queue_kind=session.queue_kind,  # type: ignore[arg-type]
        scope_key=session.scope_key,
        status=session.status,  # type: ignore[arg-type]
        started_at=session.started_at,
        completed_at=session.completed_at,
        current_position=current_position,
        total_count=len(session.items),
        items=[
            PodcastReviewSessionItemResponse(
                id=item.id,
                position=item.position,
                status=item.status,  # type: ignore[arg-type]
                clip=clip_response(
                    item.clip,
                    title=labels.get(item.clip.episode_id, ("Podcast Clip", None))[0],
                    source_title=labels.get(item.clip.episode_id, ("", None))[1],
                ),
            )
            for item in session.items
        ],
    )
