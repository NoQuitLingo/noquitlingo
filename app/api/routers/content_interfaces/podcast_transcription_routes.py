from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.config import settings
from app.core.db import get_db
from app.models.content.podcast_schemas import (
    SaveTranscriptionResultRequest,
    StartTranscriptionRequest,
    TranscribeResponse,
)
from app.services.content import podcast_transcription_service

router = APIRouter()


def _setting_or_none(value: str | None) -> str | None:
    normalized = (value or "").strip()
    return normalized or None


@router.post(
    "/episode/{episode_id}/transcription-job",
    response_model=TranscribeResponse,
)
async def start_transcription_job(
    episode_id: int,
    req: StartTranscriptionRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        await podcast_transcription_service.ensure_episode_transcription_access(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
        )
        status = await podcast_transcription_service.queue_episode_transcription(
            db=db,
            episode_id=episode_id,
            force=req.force,
            remote_url=_setting_or_none(settings.TRANSCRIPTION_REMOTE_URL),
            api_key=_setting_or_none(settings.TRANSCRIPTION_REMOTE_API_KEY),
            remote_provider=_setting_or_none(settings.TRANSCRIPTION_REMOTE_PROVIDER),
            remote_model=_setting_or_none(settings.TRANSCRIPTION_REMOTE_MODEL),
        )
    except podcast_transcription_service.TranscriptionAlreadyRunningError as exc:
        return TranscribeResponse(
            status=exc.status,
            message=f"Transcription already {exc.status}.",
        )
    except podcast_transcription_service.EpisodeAccessDeniedError as exc:
        raise HTTPException(
            status_code=403,
            detail="Podcast episode access denied",
        ) from exc
    except podcast_transcription_service.EpisodeNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Episode not found") from exc

    return TranscribeResponse(status=status, message="Transcription queued.")


@router.post(
    "/episode/{episode_id}/transcription-result",
    response_model=TranscribeResponse,
)
async def save_transcription_result(
    episode_id: int,
    req: SaveTranscriptionResultRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id

    try:
        await podcast_transcription_service.save_episode_transcription_result(
            db=db,
            episode_id=episode_id,
            full_text=req.full_text,
            segments=req.segments,
        )
    except podcast_transcription_service.EpisodeNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Episode not found") from exc

    return TranscribeResponse(status="completed", message="Transcript saved.")
