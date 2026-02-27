from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.services.content.content_service import content_service

router = APIRouter()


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
    from app.models.content.content_schemas import (
        ContentBlock,
        BlockType,
        ContentBundle,
    )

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
    from app.models.content.content_schemas import (
        BlockType,
        ContentBlock,
        ContentBundle,
        SourceType,
    )
    from app.models.content.podcast_orm import (
        PodcastEpisode,
        PodcastFeed,
        UserEpisodeState,
    )

    stmt = (
        select(PodcastEpisode, PodcastFeed)
        .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
        .where(PodcastEpisode.id == episode_id)
    )
    result = await db.execute(stmt)
    row = result.first()

    if not row:
        raise HTTPException(status_code=404, detail="Episode not found")

    episode, feed = row

    if episode.transcript_status != "completed" or not episode.transcript_segments:
        raise HTTPException(
            status_code=400,
            detail="Transcription not available. Please generate transcription first.",
        )

    state_stmt = select(UserEpisodeState).where(
        UserEpisodeState.user_id == user_id,
        UserEpisodeState.episode_id == episode_id,
    )
    state_result = await db.execute(state_stmt)
    user_state = state_result.scalar_one_or_none()

    normalized_segments = sorted(
        episode.transcript_segments,
        key=lambda seg: (
            float(seg.get("start_time", 0.0) or 0.0),
            float(seg.get("end_time", 0.0) or 0.0),
        ),
    )

    blocks = []
    for seg in normalized_segments:
        start_time = float(seg.get("start_time", 0.0) or 0.0)
        end_time = float(seg.get("end_time", 0.0) or 0.0)
        if end_time <= start_time:
            end_time = start_time + 0.05

        block = ContentBlock(
            type=BlockType.AUDIO_SEGMENT,
            text=seg.get("text", ""),
            sentences=[seg.get("text", "")],
            start_time=start_time,
            end_time=end_time,
        )
        blocks.append(block)

    full_text = " ".join(seg.get("text", "") for seg in normalized_segments)

    return ContentBundle(
        id=f"podcast:{episode_id}",
        source_type=SourceType.PODCAST,
        title=episode.title,
        audio_url=episode.audio_url,
        blocks=blocks,
        full_text=full_text,
        metadata={
            "episode_id": episode_id,
            "feed_id": feed.id,
            "feed_title": feed.title,
            "description": episode.description,
            "duration_seconds": episode.duration_seconds,
            "published_at": episode.published_at.isoformat()
            if episode.published_at
            else None,
            "image_url": episode.image_url or feed.image_url,
            "current_position": user_state.current_position_seconds
            if user_state
            else 0.0,
            "is_finished": user_state.is_finished if user_state else False,
            "capabilities": content_service.get_provider(
                SourceType.PODCAST
            ).get_capabilities(),
        },
    )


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
