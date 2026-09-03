"""
Audiobook API Router.
Endpoints for browsing and streaming audiobooks with subtitle sync.
"""

from fastapi import APIRouter, HTTPException, Query, BackgroundTasks, Depends
from fastapi.responses import FileResponse
from fastapi.concurrency import run_in_threadpool
from typing import Optional
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
import logging
from pathlib import Path

from app.api.deps.auth import get_current_user_id
from app.core.datetime_utils import utc_now
from app.core.db import get_db
from app.models.orm import ContentProgressCursor
from app.services.content.audiobook.audiobook_identity import (
    AudiobookContentOrigin,
    build_audiobook_progress_content_id,
    build_audiobook_progress_locator,
)
from app.services.core.observability import ApplicationError
from app.services.learning.progress_activity import progress_activity_at
from app.services.content.core.content_service import content_service
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.models.content.content_schemas import SourceType
from app.services.transcription import (
    AudioInput,
    BaseTranscriptionEngine,
    get_default_engine,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/content/audiobook", tags=["audiobook"])


class TranscribeRequest(BaseModel):
    force: bool = False
    remote_url: Optional[str] = None
    api_key: Optional[str] = None


class AudiobookTranscriptionRuntimeUnavailable(RuntimeError):
    """Raised when no configured transcription engine can accept the job."""


class AudiobookProgressUpsertRequest(BaseModel):
    track_index: int = 0
    position_seconds: float = 0.0
    duration_seconds: float = 0.0
    is_finished: bool = False
    last_mode: Optional[str] = None


def get_audiobook_provider() -> AudiobookProvider:
    """Get the AudiobookProvider instance from content_service."""
    provider = content_service._providers.get(SourceType.AUDIOBOOK)
    if not isinstance(provider, AudiobookProvider):
        raise HTTPException(500, "AudiobookProvider not registered")
    return provider


@router.get("/")
async def list_audiobooks():
    """List all available audiobooks."""
    provider = get_audiobook_provider()
    return await run_in_threadpool(provider.list_audiobooks)


@router.get("/{book_id}")
async def get_audiobook(book_id: str, track: int = Query(0, ge=0)):
    """Get audiobook content with subtitle segments for a specific track."""
    try:
        bundle = await content_service.get_content(
            SourceType.AUDIOBOOK,
            book_id=book_id,
            track_index=track,
        )
        return bundle.model_dump()
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))


@router.get("/{book_id}/progress")
async def get_audiobook_progress(
    book_id: str,
    origin: AudiobookContentOrigin = Query("remote"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    progress_content_id = build_audiobook_progress_content_id(book_id, origin)
    result = await db.execute(
        select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "audiobook",
            ContentProgressCursor.content_id == progress_content_id,
        )
    )
    cursor = result.scalar_one_or_none()
    if not cursor:
        return {
            "book_id": book_id,
            "content_origin": origin,
            "track_index": 0,
            "position_seconds": 0.0,
            "duration_seconds": 0.0,
            "is_finished": False,
            "last_mode": None,
            "updated_at": None,
        }

    activity_at = progress_activity_at(cursor)
    return {
        "book_id": book_id,
        "content_origin": origin,
        "track_index": cursor.track_index,
        "position_seconds": cursor.position_seconds,
        "duration_seconds": cursor.duration_seconds,
        "is_finished": cursor.is_finished,
        "last_mode": cursor.last_mode,
        "updated_at": activity_at.isoformat() if activity_at else None,
    }


@router.put("/{book_id}/progress")
async def upsert_audiobook_progress(
    book_id: str,
    req: AudiobookProgressUpsertRequest,
    origin: AudiobookContentOrigin = Query("remote"),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    safe_track = max(0, int(req.track_index))
    safe_position = max(0.0, float(req.position_seconds or 0.0))
    safe_duration = max(0.0, float(req.duration_seconds or 0.0))
    progress_content_id = build_audiobook_progress_content_id(book_id, origin)
    progress_locator = build_audiobook_progress_locator(book_id, origin)

    result = await db.execute(
        select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "audiobook",
            ContentProgressCursor.content_id == progress_content_id,
        )
    )
    cursor = result.scalar_one_or_none()
    now = utc_now()
    if not cursor:
        cursor = ContentProgressCursor(
            user_id=user_id,
            source_type="audiobook",
            content_id=progress_content_id,
            track_index=safe_track,
            position_seconds=safe_position,
            duration_seconds=safe_duration,
            is_finished=bool(req.is_finished),
            last_mode=req.last_mode,
            locator=progress_locator,
            last_activity_at=now,
            updated_at=now,
        )
        db.add(cursor)
    else:
        cursor.track_index = safe_track
        cursor.position_seconds = safe_position
        cursor.duration_seconds = safe_duration
        cursor.is_finished = bool(req.is_finished)
        cursor.locator = progress_locator
        cursor.last_activity_at = now
        cursor.updated_at = now
        if req.last_mode is not None:
            cursor.last_mode = req.last_mode

    await db.commit()
    await db.refresh(cursor)

    activity_at = progress_activity_at(cursor)
    return {
        "success": True,
        "book_id": book_id,
        "content_origin": origin,
        "track_index": cursor.track_index,
        "position_seconds": cursor.position_seconds,
        "duration_seconds": cursor.duration_seconds,
        "is_finished": cursor.is_finished,
        "last_mode": cursor.last_mode,
        "updated_at": activity_at.isoformat() if activity_at else None,
    }


@router.get("/{book_id}/tracks")
async def get_tracks(book_id: str):
    """Get list of tracks for an audiobook."""
    provider = get_audiobook_provider()
    tracks = await run_in_threadpool(provider.get_tracks, book_id)
    if not tracks:
        raise HTTPException(404, f"Audiobook not found: {book_id}")
    return tracks


@router.get("/{book_id}/audio")
async def get_audio(book_id: str, track: int = Query(0, ge=0)):
    """Stream the audio file for a specific track."""
    provider = get_audiobook_provider()
    result = await run_in_threadpool(provider.get_audio_file, book_id, track)

    if not result:
        raise HTTPException(404, f"Audio not found: {book_id}")

    audio_path, mime_type = result
    return FileResponse(
        audio_path,
        media_type=mime_type,
        filename=audio_path.name,
        headers={"X-Accel-Buffering": "no"},
    )


@router.get("/{book_id}/cover")
async def get_cover(book_id: str):
    """Serve local audiobook cover image if available."""
    provider = get_audiobook_provider()
    result = await run_in_threadpool(provider.get_cover_file, book_id)

    if not result:
        raise HTTPException(404, f"Cover not found: {book_id}")

    cover_path, mime_type = result
    return FileResponse(
        cover_path,
        media_type=mime_type,
        filename=cover_path.name,
    )


@router.head("/{book_id}/audio")
async def head_audio(book_id: str, track: int = Query(0, ge=0)):
    """HEAD request for audio file (for range request support)."""
    provider = get_audiobook_provider()
    result = await run_in_threadpool(provider.get_audio_file, book_id, track)

    if not result:
        raise HTTPException(404, f"Audio not found: {book_id}")

    audio_path, mime_type = result
    file_stat = await run_in_threadpool(audio_path.stat)
    file_size = file_stat.st_size

    return FileResponse(
        audio_path,
        media_type=mime_type,
        headers={
            "Content-Length": str(file_size),
            "Accept-Ranges": "bytes",
            "X-Accel-Buffering": "no",
        },
    )


# --- Transcription Helper Functions ---


def _format_timestamp(seconds: float) -> str:
    """Convert seconds to SRT timestamp format (HH:MM:SS,mmm)."""
    whole_seconds = int(seconds)
    milliseconds = int((seconds - whole_seconds) * 1000)

    hours = whole_seconds // 3600
    minutes = (whole_seconds % 3600) // 60
    secs = whole_seconds % 60

    return f"{hours:02d}:{minutes:02d}:{secs:02d},{milliseconds:03d}"


def _segments_to_srt(segments: list) -> str:
    """Convert transcription segments to SRT format."""
    srt_parts = []
    for i, seg in enumerate(segments, 1):
        if isinstance(seg, dict):
            start = seg.get("start_time", 0.0)
            end = seg.get("end_time", 0.0)
            text = seg.get("text", "")
        else:
            start = seg.start_time
            end = seg.end_time
            text = seg.text

        srt_parts.append(f"{i}")
        srt_parts.append(f"{_format_timestamp(start)} --> {_format_timestamp(end)}")
        srt_parts.append(f"{text}\n")

    return "\n".join(srt_parts)


def _resolve_audiobook_transcription_engine(
    remote_url: Optional[str],
    api_key: Optional[str],
) -> BaseTranscriptionEngine:
    """Resolve and validate the engine before accepting a background job."""
    try:
        engine = get_default_engine(remote_url=remote_url, api_key=api_key)
        if not engine.is_available():
            raise RuntimeError("Transcription engine is unavailable")
        return engine
    except Exception as exc:
        raise AudiobookTranscriptionRuntimeUnavailable from exc


async def _run_audiobook_transcription(
    book_id: str,
    track_index: int,
    audio_path: Path,
    subtitle_path: Path,
    remote_url: Optional[str] = None,
    api_key: Optional[str] = None,
    engine: Optional[BaseTranscriptionEngine] = None,
):
    """Background task to run transcription for an audiobook track."""
    logger.info(f"Starting audiobook transcription for {book_id} track {track_index}")

    try:
        # Run transcription in thread pool (CPU/GPU bound)
        def do_transcription():
            resolved_engine = engine or _resolve_audiobook_transcription_engine(
                remote_url,
                api_key,
            )

            # Load audio
            audio_input = AudioInput.from_file(audio_path)

            # Transcribe
            result = resolved_engine.transcribe(audio_input)
            return result

        result = await run_in_threadpool(do_transcription)

        logger.info(f"Transcription complete: {len(result.segments)} segments")

        # Convert to SRT format
        srt_content = _segments_to_srt(result.segments)

        # Write to file (blocking I/O in threadpool)
        def write_file():
            subtitle_path.write_text(srt_content, encoding="utf-8")

        await run_in_threadpool(write_file)

        logger.info(f"Saved subtitles to {subtitle_path}")

    except Exception as e:
        import traceback

        logger.error(
            f"Audiobook transcription failed for {book_id}: {e}\n{traceback.format_exc()}"
        )


@router.post("/{book_id}/transcribe")
async def transcribe_audiobook(
    book_id: str,
    background_tasks: BackgroundTasks,
    track: int = Query(0, ge=0),
    req: Optional[TranscribeRequest] = None,
    user_id: str = Depends(get_current_user_id),
):
    """
    Trigger AI transcription for an audiobook track.
    Generates an SRT subtitle file in the book's directory.
    """
    provider = get_audiobook_provider()

    # Get audio file path
    result = await run_in_threadpool(provider.get_audio_file, book_id, track)
    if not result:
        raise HTTPException(404, f"Audio track {track} not found for book: {book_id}")

    audio_path, _ = result

    # Determine subtitle path (same name as audio but with .srt extension)
    # Note: Audio path might be "chapter1.mp3", so we want "chapter1.srt"
    subtitle_path = audio_path.with_suffix(".srt")

    # Check if subtitle already exists
    should_force = req.force if req else False

    subtitle_exists = await run_in_threadpool(subtitle_path.exists)
    if subtitle_exists and not should_force:
        raise HTTPException(
            status_code=409,
            detail="Subtitle file already exists. Use force=true to overwrite.",
        )

    # Parse options
    remote_url = req.remote_url if req else None
    api_key = req.api_key if req else None

    try:
        engine = await run_in_threadpool(
            lambda: _resolve_audiobook_transcription_engine(remote_url, api_key)
        )
    except AudiobookTranscriptionRuntimeUnavailable:
        raise ApplicationError(
            code="audiobook.transcription_runtime_unavailable",
            status_code=503,
            safe_message="Audiobook transcription is not configured.",
        ) from None

    # Start background task
    background_tasks.add_task(
        _run_audiobook_transcription,
        book_id,
        track,
        audio_path,
        subtitle_path,
        remote_url,
        api_key,
        engine,
    )

    return {
        "status": "pending",
        "message": "Transcription started in background",
        "audio_file": audio_path.name,
        "target_subtitle": subtitle_path.name,
    }
