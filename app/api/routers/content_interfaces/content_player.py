import logging
import time

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.services.content.core.content_service import content_service

router = APIRouter()
logger = logging.getLogger("app.content_player")


@router.get("/api/content/player/{source_type}/{content_id}")
async def get_player_content(
    source_type: str,
    content_id: str,
    track: int = 0,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Get unified content bundle for audio player.

    Supports both podcast episodes (with transcription) and audiobooks.
    Returns ContentBundle format compatible with AudioContentRenderer.

    Args:
        source_type: "podcast" or "audiobook"
        content_id: Episode ID (podcast) or book ID (audiobook)
        track: Track index for audiobooks (default 0)

    Returns:
        ContentBundle with audio_url and time-aligned segments
    """
    if source_type == "podcast":
        return await _get_podcast_player_content(int(content_id), user_id, db)
    if source_type == "audiobook":
        return await _get_audiobook_player_content(content_id, track, user_id, db)

    raise HTTPException(
        status_code=400,
        detail=f"Invalid source_type: {source_type}. Must be 'podcast' or 'audiobook'",
    )


async def _get_podcast_player_content(episode_id: int, user_id: str, db: AsyncSession):
    """Get podcast episode content for unified player."""
    from app.models.content.podcast_orm import (
        PodcastEpisode,
        PodcastEpisodeProgress,
        PodcastFeed,
    )

    started_at = time.perf_counter()
    stmt = (
        select(PodcastEpisode, PodcastFeed, PodcastEpisodeProgress)
        .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
        .outerjoin(
            PodcastEpisodeProgress,
            and_(
                PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                PodcastEpisodeProgress.user_id == user_id,
            ),
        )
        .where(PodcastEpisode.id == episode_id)
        .options(
            load_only(
                PodcastEpisode.id,
                PodcastEpisode.title,
                PodcastEpisode.description,
                PodcastEpisode.audio_url,
                PodcastEpisode.duration_seconds,
                PodcastEpisode.image_url,
                PodcastEpisode.published_at,
                PodcastEpisode.transcript_status,
                PodcastEpisode.transcript_segments,
            ),
            load_only(
                PodcastFeed.id,
                PodcastFeed.title,
                PodcastFeed.image_url,
            ),
            load_only(
                PodcastEpisodeProgress.position_seconds,
                PodcastEpisodeProgress.duration_seconds,
                PodcastEpisodeProgress.is_finished,
            ),
        )
    )
    query_started_at = time.perf_counter()
    result = await db.execute(stmt)
    row = result.first()
    query_ms = (time.perf_counter() - query_started_at) * 1000

    if not row:
        raise HTTPException(status_code=404, detail="Episode not found")

    episode, feed, user_state = row

    if episode.transcript_status != "completed" or not episode.transcript_segments:
        raise HTTPException(
            status_code=400,
            detail="Transcription not available. Please generate transcription first.",
        )

    build_started_at = time.perf_counter()
    bundle = await run_in_threadpool(_build_podcast_player_bundle, episode, feed)
    build_ms = (time.perf_counter() - build_started_at) * 1000
    total_ms = (time.perf_counter() - started_at) * 1000
    logger.info(
        "Podcast player bundle built: episode_id=%s segments=%s query_ms=%.1f build_ms=%.1f route_ms=%.1f",
        episode_id,
        len(episode.transcript_segments or []),
        query_ms,
        build_ms,
        total_ms,
    )
    return _merge_podcast_user_state(bundle, user_state)


def _is_sorted_segments(segments: list[dict]) -> bool:
    previous_start = float("-inf")
    previous_end = float("-inf")
    for segment in segments:
        start = float(segment.get("start_time", 0.0) or 0.0)
        end = float(segment.get("end_time", 0.0) or 0.0)
        if start < previous_start:
            return False
        if start == previous_start and end < previous_end:
            return False
        previous_start = start
        previous_end = end
    return True


def _build_podcast_player_bundle(episode, feed):
    from app.models.content.content_schemas import (
        BlockType,
        ContentBlock,
        ContentBundle,
        SourceType,
    )

    raw_segments = list(episode.transcript_segments or [])
    normalized_segments = (
        raw_segments
        if _is_sorted_segments(raw_segments)
        else sorted(
            raw_segments,
            key=lambda seg: (
                float(seg.get("start_time", 0.0) or 0.0),
                float(seg.get("end_time", 0.0) or 0.0),
            ),
        )
    )

    blocks = []
    for seg in normalized_segments:
        start_time = float(seg.get("start_time", 0.0) or 0.0)
        end_time = float(seg.get("end_time", 0.0) or 0.0)
        if end_time <= start_time:
            end_time = start_time + 0.05

        blocks.append(
            ContentBlock(
                type=BlockType.AUDIO_SEGMENT,
                text=seg.get("text", ""),
                start_time=start_time,
                end_time=end_time,
            )
        )

    return ContentBundle(
        id=f"podcast:{episode.id}",
        source_type=SourceType.PODCAST,
        title=episode.title,
        audio_url=episode.audio_url,
        blocks=blocks,
        metadata={
            "episode_id": episode.id,
            "feed_id": feed.id,
            "feed_title": feed.title,
            "description": episode.description,
            "duration_seconds": episode.duration_seconds,
            "published_at": episode.published_at.isoformat()
            if episode.published_at
            else None,
            "image_url": episode.image_url or feed.image_url,
            "capabilities": content_service.get_provider(
                SourceType.PODCAST
            ).get_capabilities(),
        },
    )


def _merge_podcast_user_state(bundle, user_state):
    metadata = dict(bundle.metadata or {})
    position = float(getattr(user_state, "position_seconds", 0.0) or 0.0)
    duration = float(
        getattr(user_state, "duration_seconds", metadata.get("duration_seconds", 0.0))
        or 0.0
    )
    progress_percent = getattr(user_state, "progress_percent", None)
    if progress_percent is None and duration > 0:
        progress_percent = round(max(0.0, min(100.0, (position / duration) * 100)), 1)

    metadata["position_seconds"] = position
    metadata["progress_percent"] = progress_percent
    metadata["is_finished"] = bool(getattr(user_state, "is_finished", False))
    bundle.metadata = metadata
    return bundle


async def _get_audiobook_player_content(
    book_id: str,
    track_index: int,
    user_id: str,
    db: AsyncSession,
):
    """Get audiobook content for unified player."""
    from app.models.orm import ContentProgressCursor
    from app.services.content_providers.audiobook_provider import AudiobookProvider

    provider = AudiobookProvider()

    try:
        bundle = await provider.fetch(book_id=book_id, track_index=track_index)
        progress_stmt = select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "audiobook",
            ContentProgressCursor.content_id == book_id,
        )
        progress_result = await db.execute(progress_stmt)
        progress = progress_result.scalar_one_or_none()
        if progress:
            metadata = dict(bundle.metadata or {})
            metadata["current_position"] = progress.position_seconds
            metadata["current_track"] = progress.track_index
            metadata["is_finished"] = progress.is_finished
            metadata["last_mode"] = progress.last_mode
            bundle.metadata = metadata
        return bundle
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
