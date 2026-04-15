from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.podcast_schemas import (
    SaveTranscriptionResultRequest,
    TranscribeResponse,
)
from app.services.content import podcast_transcription_service

router = APIRouter()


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
