import gzip
import json
import logging
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from app.api.deps.auth import get_current_user_id
from app.api.deps.content_runtime import get_managed_files
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.content.transcript_timing import read_timed_spans
from app.services.content.audiobook.managed_audiobook_bundle import (
    audiobook_bundle_response,
    resolve_audiobook_bundle,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.observability import ApplicationError
from app.services.content.core.content_service import content_service


def _private_response(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(dependencies=[Depends(_private_response)])
logger = logging.getLogger("app.content_player")


@router.get("/api/content/player/{source_type}/{content_id}")
async def get_player_content(
    request: Request,
    source_type: str,
    content_id: str,
    track: int = 0,
    core: bool = False,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    files: ManagedFiles | None = Depends(get_managed_files),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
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
        episode_id = int(content_id)
        bundle = await _get_podcast_player_content(episode_id, user_id, db)
        if core:
            from app.services.content.core.retained_json import (
                audio_core,
                retained_json_key,
                retained_json_response,
            )

            projected = await run_in_threadpool(audio_core, bundle)
            return await retained_json_response(
                projected,
                key=retained_json_key("player-core", projected["id"]),
                revision=projected["metadata"]["local_content_revision"],
                if_none_match=request.headers.get("if-none-match"),
            )
        use_gzip = _accepts_gzip(request.headers.get("accept-encoding"))
        encode_started_at = time.perf_counter()
        body, raw_bytes = await run_in_threadpool(
            _encode_podcast_player_response,
            bundle,
            use_gzip=use_gzip,
        )
        encode_ms = (time.perf_counter() - encode_started_at) * 1000
        logger.info(
            "Podcast player response encoded: episode_id=%s segments=%s "
            "gzip=%s raw_bytes=%s body_bytes=%s encode_ms=%.1f",
            episode_id,
            len(bundle["blocks"]),
            use_gzip,
            raw_bytes,
            len(body),
            encode_ms,
        )
        return Response(
            content=body,
            media_type="application/json",
            headers={
                "Content-Encoding": "gzip" if use_gzip else "identity",
                "Vary": "Accept-Encoding",
                "Cache-Control": "private, no-store",
            },
        )
    if source_type == "audiobook":
        return await _get_audiobook_player_content(
            content_id,
            track,
            user_id,
            db,
            files=files,
            session_factory=session_factory,
            core=core,
            request=request,
        )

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
                PodcastEpisode.transcript_revision,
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

    if not episode.transcript_segments:
        raise HTTPException(
            status_code=400,
            detail="Transcription not available. Please generate transcription first.",
        )

    from types import SimpleNamespace

    episode_value = SimpleNamespace(
        **{
            name: getattr(episode, name)
            for name in (
                "id",
                "title",
                "description",
                "audio_url",
                "duration_seconds",
                "image_url",
                "published_at",
                "transcript_segments",
                "transcript_revision",
            )
        }
    )
    feed_value = SimpleNamespace(id=feed.id, title=feed.title, image_url=feed.image_url)
    state_value = (
        SimpleNamespace(
            **{
                name: getattr(user_state, name, None)
                for name in ("position_seconds", "duration_seconds", "is_finished")
            }
        )
        if user_state
        else None
    )
    await db.close()
    build_started_at = time.perf_counter()
    bundle = await run_in_threadpool(
        _build_podcast_player_bundle, episode_value, feed_value
    )
    build_ms = (time.perf_counter() - build_started_at) * 1000
    total_ms = (time.perf_counter() - started_at) * 1000
    logger.info(
        "Podcast player bundle built: episode_id=%s segments=%s query_ms=%.1f build_ms=%.1f route_ms=%.1f",
        episode_id,
        len(episode_value.transcript_segments or []),
        query_ms,
        build_ms,
        total_ms,
    )
    return _merge_podcast_user_state(bundle, state_value)


def _accepts_gzip(accept_encoding: str | None) -> bool:
    if not accept_encoding:
        return False

    qualities: dict[str, float] = {}
    for raw_entry in accept_encoding.split(","):
        parts = [part.strip() for part in raw_entry.split(";")]
        encoding = parts[0].lower()
        if not encoding:
            continue
        quality = 1.0
        for parameter in parts[1:]:
            name, separator, raw_value = parameter.partition("=")
            if separator and name.strip().lower() == "q":
                try:
                    quality = max(0.0, min(1.0, float(raw_value.strip())))
                except ValueError:
                    quality = 0.0
                break
        qualities[encoding] = quality

    return qualities.get("gzip", qualities.get("*", 0.0)) > 0.0


def _encode_podcast_player_response(
    bundle: dict[str, Any],
    *,
    use_gzip: bool,
) -> tuple[bytes, int]:
    raw_body = json.dumps(
        bundle,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
    ).encode("utf-8")
    if not use_gzip:
        return raw_body, len(raw_body)
    return gzip.compress(raw_body, compresslevel=6, mtime=0), len(raw_body)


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


def _build_podcast_player_bundle(episode, feed) -> dict[str, Any]:
    from app.models.content.content_schemas import SourceType
    from app.services.content.media_language import podcast_language
    from app.language_core.material import restrict_learning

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

        text = seg.get("text", "")
        block = {
            "type": "audio_segment",
            "text": text,
            "start_time": start_time,
            "end_time": end_time,
        }
        if seg.get("timed_spans") and isinstance(text, str):
            spans = read_timed_spans(
                seg["timed_spans"],
                text,
                start_ms=round(start_time * 1000),
                end_ms=round(end_time * 1000),
            )
            if spans:
                block["timed_spans"] = [span.model_dump() for span in spans]
        blocks.append(block)

    return {
        "id": f"podcast:{episode.id}",
        "source_type": SourceType.PODCAST.value,
        "title": episode.title,
        "audio_url": episode.audio_url,
        "blocks": blocks,
        "metadata": restrict_learning(
            {
                **podcast_language(episode, feed),
                "episode_id": episode.id,
                "transcript_revision": getattr(
                    episode, "transcript_revision", "legacy"
                ),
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
            }
        ),
    }


def _merge_podcast_user_state(bundle: dict[str, Any], user_state):
    metadata = dict(bundle.get("metadata") or {})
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
    bundle["metadata"] = metadata
    return bundle


async def _get_audiobook_player_content(
    book_id: str,
    track_index: int,
    user_id: str,
    db: AsyncSession,
    *,
    files: ManagedFiles | None = None,
    session_factory: AsyncSessionFactory | None = None,
    core: bool = False,
    request: Request | None = None,
):
    """Get audiobook content for unified player."""
    from app.models.orm import ContentProgressCursor
    from app.services.content_providers.audiobook_provider import AudiobookProvider

    try:
        managed = await resolve_audiobook_bundle(
            db,
            user_id=user_id,
            book_id=book_id,
            track_index=track_index,
            include_progress=not core,
        )
        if managed is not None:
            await db.close()
            return audiobook_bundle_response(
                files,
                managed,
                session_factory=session_factory,
                user_id=user_id,
                retained_core=core,
            )
        progress_stmt = select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "audiobook",
            ContentProgressCursor.content_id == book_id,
        )
        progress_result = await db.execute(progress_stmt)
        progress = progress_result.scalar_one_or_none()
        personal_state = (
            {
                "current_position": progress.position_seconds,
                "current_track": progress.track_index,
                "is_finished": progress.is_finished,
                "last_mode": progress.last_mode,
            }
            if progress
            else {}
        )
        await db.close()
        bundle = await AudiobookProvider().fetch(
            book_id=book_id, track_index=track_index
        )
        if core:
            from app.services.content.core.retained_json import (
                audio_core,
                retained_json_key,
                retained_json_response,
            )

            projected = await run_in_threadpool(
                audio_core, bundle.model_dump(mode="json")
            )
            return await retained_json_response(
                projected,
                key=retained_json_key("player-core", projected["id"]),
                revision=projected["metadata"]["local_content_revision"],
                if_none_match=request.headers.get("if-none-match") if request else None,
            )
        bundle.metadata = {**dict(bundle.metadata or {}), **personal_state}
        return bundle
    except FileNotFoundError:
        raise HTTPException(
            status_code=404,
            detail="Audiobook not found",
            headers={"Cache-Control": "private, no-store"},
        ) from None
    except ApplicationError:
        raise
    except Exception:
        logger.exception("Audiobook player content failed")
        raise HTTPException(
            status_code=500, detail="Audiobook content is unavailable"
        ) from None
