from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.services.content.content_service import content_service
from app.services.core.cache_service import cache_service

router = APIRouter()

PODCAST_PLAYER_STATIC_CACHE_TTL_SECONDS = 120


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

    cached_bundle = await _get_cached_podcast_player_bundle(episode_id)
    if cached_bundle is not None:
        return await _attach_podcast_user_state(cached_bundle, user_id, episode_id, db)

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
    )
    result = await db.execute(stmt)
    row = result.first()

    if not row:
        raise HTTPException(status_code=404, detail="Episode not found")

    episode, feed, user_state = row

    if episode.transcript_status != "completed" or not episode.transcript_segments:
        raise HTTPException(
            status_code=400,
            detail="Transcription not available. Please generate transcription first.",
        )

    bundle = _build_podcast_player_bundle(episode, feed)
    await _cache_podcast_player_bundle(episode_id, bundle)
    return _merge_podcast_user_state(bundle, user_state)


def _podcast_player_cache_key(episode_id: int) -> str:
    return cache_service.namespaced("content", "player", "podcast", str(episode_id))


async def _get_cached_podcast_player_bundle(episode_id: int):
    from app.models.content.content_schemas import ContentBundle

    cached = await cache_service.get(_podcast_player_cache_key(episode_id))
    if cached is None:
        return None
    return ContentBundle.model_validate(cached)


async def _cache_podcast_player_bundle(episode_id: int, bundle) -> None:
    await cache_service.set(
        _podcast_player_cache_key(episode_id),
        bundle.model_dump(mode="json"),
        ttl_seconds=PODCAST_PLAYER_STATIC_CACHE_TTL_SECONDS,
    )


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
    resume_position = float(
        getattr(
            user_state,
            "resume_position_seconds",
            getattr(user_state, "current_position_seconds", 0.0),
        )
        or 0.0
    )
    furthest_position = float(
        getattr(user_state, "furthest_position_seconds", resume_position) or 0.0
    )
    duration = float(
        getattr(user_state, "duration_seconds", metadata.get("duration_seconds", 0.0))
        or 0.0
    )
    progress_percent = getattr(user_state, "progress_percent", None)
    if progress_percent is None and duration > 0:
        progress_percent = int(
            max(0, min(100, round((furthest_position / duration) * 100)))
        )

    metadata["current_position"] = resume_position
    metadata["resume_position_seconds"] = resume_position
    metadata["furthest_position_seconds"] = furthest_position
    metadata["progress_percent"] = progress_percent
    metadata["is_finished"] = bool(getattr(user_state, "is_finished", False))
    bundle.metadata = metadata
    return bundle


async def _attach_podcast_user_state(
    bundle, user_id: str, episode_id: int, db: AsyncSession
):
    from app.models.content.podcast_orm import PodcastEpisodeProgress

    state_stmt = select(PodcastEpisodeProgress).where(
        PodcastEpisodeProgress.user_id == user_id,
        PodcastEpisodeProgress.episode_id == episode_id,
    )
    state_result = await db.execute(state_stmt)
    user_state = state_result.scalar_one_or_none()
    return _merge_podcast_user_state(bundle, user_state)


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
