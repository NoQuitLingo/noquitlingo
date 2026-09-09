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

from app.api.deps.auth import get_current_user_id
from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.content.audiobook_schemas import (
    AudiobookTranscriptionStartResponse,
    AudiobookTranscriptionStatusResponse,
)
from app.models.orm import ContentProgressCursor
from app.services.content.audiobook.audiobook_identity import (
    AudiobookContentOrigin,
    build_audiobook_progress_content_id,
    build_audiobook_progress_locator,
)
from app.services.content.audiobook.audiobook_transcription_service import (
    AudiobookTranscriptionBusy,
    AudiobookTranscriptionService,
)
from app.services.core.observability import ApplicationError
from app.services.learning.progress_activity import progress_activity_at
from app.services.content.core.content_service import content_service
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.models.content.content_schemas import SourceType
from app.services.transcription import (
    BaseTranscriptionEngine,
    get_default_engine,
)
from app.services.transcription.job_limiter import transcription_job_limiter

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


def get_audiobook_transcription_service(
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> AudiobookTranscriptionService:
    return AudiobookTranscriptionService(session_factory, transcription_job_limiter)


@router.get(
    "/{book_id}/transcription", response_model=AudiobookTranscriptionStatusResponse
)
async def get_audiobook_transcription(
    book_id: str,
    track: int = Query(0, ge=0),
    user_id: str = Depends(get_current_user_id),
    service: AudiobookTranscriptionService = Depends(
        get_audiobook_transcription_service
    ),
):
    provider = get_audiobook_provider()
    try:
        target = await run_in_threadpool(
            provider.get_transcription_target, book_id, track
        )
        job = await service.latest(target.resource_key)
        # Read after the job: observing completion must also observe its rename.
        current = await run_in_threadpool(
            provider.get_transcription_target, book_id, track
        )
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Audiobook track not found") from None
    return AudiobookTranscriptionStatusResponse(
        subtitle_revision=current.subtitle_revision, job=job
    )


@router.post(
    "/{book_id}/transcribe", response_model=AudiobookTranscriptionStartResponse
)
async def transcribe_audiobook(
    book_id: str,
    background_tasks: BackgroundTasks,
    track: int = Query(0, ge=0),
    req: Optional[TranscribeRequest] = None,
    user_id: str = Depends(get_current_user_id),
    service: AudiobookTranscriptionService = Depends(
        get_audiobook_transcription_service
    ),
):
    """
    Trigger AI transcription for an audiobook track.
    Generates an SRT subtitle file in the book's directory.
    """
    provider = get_audiobook_provider()

    try:
        target = await run_in_threadpool(
            provider.get_transcription_target, book_id, track
        )
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "Audiobook track not found") from None

    # Check if subtitle already exists
    should_force = req.force if req else False

    if target.subtitle_revision != "missing" and not should_force:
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

    try:
        accepted = await service.accept(target, user_id)
    except AudiobookTranscriptionBusy:
        raise ApplicationError(
            code="audiobook.transcription_busy",
            status_code=429,
            safe_message="Transcription queue is full. Try again later.",
        ) from None
    if accepted.reservation is not None:
        background_tasks.add_task(service.run, accepted, target, engine)
    return AudiobookTranscriptionStartResponse(job=accepted.job)
