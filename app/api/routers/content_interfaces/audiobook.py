"""
Audiobook API Router.
Endpoints for browsing and streaming audiobooks with subtitle sync.
"""

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Response,
)
from fastapi.responses import FileResponse
from fastapi.concurrency import run_in_threadpool
from typing import Optional
from urllib.parse import quote
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
import logging

from app.api.deps.auth import get_current_user_id, get_optional_current_user_id
from app.core.datetime_utils import utc_now
from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    get_db,
    open_async_session,
)
from app.models.content.audiobook_schemas import (
    AudiobookMediaAccessResponse,
    AudiobookTranscriptionStartResponse,
    AudiobookTranscriptionStatusResponse,
)
from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.orm import ContentProgressCursor
from app.services.content.audiobook.audiobook_identity import (
    AudiobookContentOrigin,
    build_audiobook_progress_content_id,
    build_audiobook_progress_locator,
)
from app.services.content.audiobook.audiobook_playback_token_service import (
    AudiobookMediaPurpose,
    create_audiobook_playback_token,
    verify_audiobook_playback_token,
)
from app.services.content.audiobook.audiobook_transcription_service import (
    AudiobookTranscriptionBusy,
    AudiobookTranscriptionService,
)
from app.config import settings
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


def _provider_is_managed(provider: AudiobookProvider, book_id: str) -> bool:
    checker = getattr(provider, "is_managed_book_id", None)
    return bool(checker(book_id)) if callable(checker) else False


def _managed_asset_id(provider: AudiobookProvider, book_id: str) -> str | None:
    if not _provider_is_managed(provider, book_id):
        return None
    return str(book_id).removeprefix("managed-")


def _resolved_user_id(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


async def _ready_managed_asset_ids(
    session_factory: AsyncSessionFactory,
) -> set[str]:
    async with open_async_session(session_factory) as db:
        return {
            str(asset_id)
            for asset_id in (
                await db.scalars(
                    select(ContentUploadAsset.id)
                    .where(ContentUploadAsset.content_kind == "audiobook")
                    .where(ContentUploadAsset.status == "ready")
                )
            ).all()
        }


async def _managed_book_is_ready(
    provider: AudiobookProvider,
    session_factory: AsyncSessionFactory,
    book_id: str,
) -> bool:
    asset_id = _managed_asset_id(provider, book_id)
    if asset_id is None:
        return False
    async with open_async_session(session_factory) as db:
        return bool(
            await db.scalar(
                select(ContentUploadAsset.id)
                .where(ContentUploadAsset.id == asset_id)
                .where(ContentUploadAsset.content_kind == "audiobook")
                .where(ContentUploadAsset.status == "ready")
            )
        )


async def _require_managed_book_access(
    *,
    provider: AudiobookProvider,
    session_factory: AsyncSessionFactory,
    book_id: str,
    user_id: str | None,
) -> None:
    if not _provider_is_managed(provider, book_id):
        return
    if _resolved_user_id(user_id) is None or not await _managed_book_is_ready(
        provider, session_factory, book_id
    ):
        raise HTTPException(404, "Audiobook not found")


async def _require_managed_media_access(
    *,
    provider: AudiobookProvider,
    session_factory: AsyncSessionFactory,
    book_id: str,
    user_id: str | None,
    media_token: str | None,
    purpose: AudiobookMediaPurpose,
    track: int | None = None,
) -> None:
    if not _provider_is_managed(provider, book_id):
        return
    ready = await _managed_book_is_ready(provider, session_factory, book_id)
    token_valid = bool(
        media_token
        and verify_audiobook_playback_token(
            media_token,
            book_id=book_id,
            purpose=purpose,
            track_index=track,
        )
    )
    if not ready or (_resolved_user_id(user_id) is None and not token_valid):
        raise HTTPException(404, "Audiobook not found")


def _catalog_public_projection(item: dict) -> dict:
    return {key: value for key, value in item.items() if not str(key).startswith("_")}


@router.get("/")
async def list_audiobooks(
    response: Response = None,
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """List operator books publicly and ready managed books to signed-in users."""
    provider = get_audiobook_provider()
    resolved_user_id = _resolved_user_id(user_id)
    list_kwargs = (
        {"include_managed": resolved_user_id is not None}
        if callable(getattr(provider, "is_managed_book_id", None))
        else {}
    )
    catalog = await run_in_threadpool(provider.list_audiobooks, **list_kwargs)
    if resolved_user_id is not None:
        ready_asset_ids = await _ready_managed_asset_ids(session_factory)
        catalog = [
            item
            for item in catalog
            if not item.get("managed")
            or _managed_asset_id(provider, str(item.get("id") or "")) in ready_asset_ids
        ]
    if response is not None:
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["Vary"] = "Authorization, X-Lumora-Local-Profile-ID"
    return [_catalog_public_projection(item) for item in catalog]


@router.get("/{book_id}")
async def get_audiobook(
    book_id: str,
    track: int = Query(0, ge=0),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Get audiobook content with subtitle segments for a specific track."""
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    try:
        bundle = await content_service.get_content(
            SourceType.AUDIOBOOK,
            book_id=book_id,
            track_index=track,
        )
        return bundle.model_dump()
    except FileNotFoundError:
        raise HTTPException(404, "Audiobook not found") from None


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


@router.get(
    "/{book_id}/media-access",
    response_model=AudiobookMediaAccessResponse,
)
async def get_audiobook_media_access(
    book_id: str,
    response: Response,
    track: int = Query(0, ge=0),
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    audio = await run_in_threadpool(provider.get_audio_file, book_id, track)
    if audio is None:
        raise HTTPException(404, "Audiobook not found")
    encoded_book_id = quote(book_id, safe="")
    if _provider_is_managed(provider, book_id):
        audio_token, _expires_at = create_audiobook_playback_token(
            book_id=book_id,
            purpose="audio",
            track_index=track,
        )
        audio_url = (
            f"/api/content/audiobook/{encoded_book_id}/audio?track={track}"
            f"&media_token={quote(audio_token, safe='')}"
        )
        cover = await run_in_threadpool(provider.get_cover_file, book_id)
        cover_url = None
        if cover is not None:
            cover_token, _cover_expires_at = create_audiobook_playback_token(
                book_id=book_id,
                purpose="cover",
            )
            cover_url = (
                f"/api/content/audiobook/{encoded_book_id}/cover"
                f"?media_token={quote(cover_token, safe='')}"
            )
    else:
        audio_url = f"/api/content/audiobook/{encoded_book_id}/audio?track={track}"
        cover_url = (
            f"/api/content/audiobook/{encoded_book_id}/cover"
            if await run_in_threadpool(provider.get_cover_file, book_id)
            else None
        )
    response.headers["Cache-Control"] = "no-store"
    return AudiobookMediaAccessResponse(
        audio_url=audio_url,
        cover_url=cover_url,
        expires_in=settings.AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES * 60,
    )


@router.get("/{book_id}/tracks")
async def get_tracks(
    book_id: str,
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Get list of tracks for an audiobook."""
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
    tracks = await run_in_threadpool(provider.get_tracks, book_id)
    if not tracks:
        raise HTTPException(404, "Audiobook not found")
    return tracks


@router.get("/{book_id}/audio")
async def get_audio(
    book_id: str,
    track: int = Query(0, ge=0),
    media_token: str | None = Query(None),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Stream the audio file for a specific track."""
    provider = get_audiobook_provider()
    await _require_managed_media_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
        media_token=media_token,
        purpose="audio",
        track=track,
    )
    result = await run_in_threadpool(provider.get_audio_file, book_id, track)

    if not result:
        raise HTTPException(404, "Audiobook not found")

    audio_path, mime_type = result
    return FileResponse(
        audio_path,
        media_type=mime_type,
        filename=audio_path.name,
        headers={"X-Accel-Buffering": "no"},
    )


@router.head("/{book_id}/cover", include_in_schema=False)
@router.get("/{book_id}/cover")
async def get_cover(
    book_id: str,
    media_token: str | None = Query(None),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """Serve local audiobook cover image if available."""
    provider = get_audiobook_provider()
    await _require_managed_media_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
        media_token=media_token,
        purpose="cover",
    )
    result = await run_in_threadpool(provider.get_cover_file, book_id)

    if not result:
        raise HTTPException(404, "Audiobook not found")

    cover_path, mime_type = result
    return FileResponse(
        cover_path,
        media_type=mime_type,
        filename=cover_path.name,
    )


@router.head("/{book_id}/audio")
async def head_audio(
    book_id: str,
    track: int = Query(0, ge=0),
    media_token: str | None = Query(None),
    user_id: str | None = Depends(get_optional_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    """HEAD request for audio file (for range request support)."""
    provider = get_audiobook_provider()
    await _require_managed_media_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
        media_token=media_token,
        purpose="audio",
        track=track,
    )
    result = await run_in_threadpool(provider.get_audio_file, book_id, track)

    if not result:
        raise HTTPException(404, "Audiobook not found")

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
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    service: AudiobookTranscriptionService = Depends(
        get_audiobook_transcription_service
    ),
):
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )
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
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    service: AudiobookTranscriptionService = Depends(
        get_audiobook_transcription_service
    ),
):
    """
    Trigger AI transcription for an audiobook track.
    Generates an SRT subtitle file in the book's directory.
    """
    provider = get_audiobook_provider()
    await _require_managed_book_access(
        provider=provider,
        session_factory=session_factory,
        book_id=book_id,
        user_id=user_id,
    )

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
