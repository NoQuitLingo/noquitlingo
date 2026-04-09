import asyncio
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionLocal, get_db
from app.models.content.podcast_schemas import (
    TranscribeRequest,
    TranscribeResponse,
    TranscriptionProbeRequest,
    TranscriptionProbeResponse,
)
from app.services.content import podcast_transcription_service
from app.services.transcription import AudioInput

logger = logging.getLogger(__name__)

router = APIRouter()


@router.post(
    "/transcription/probe",
    response_model=TranscriptionProbeResponse,
)
async def probe_transcription_service(
    req: TranscriptionProbeRequest,
    user_id: str = Depends(get_current_user_id),
):
    import httpx

    _ = user_id

    remote_provider = (req.remote_provider or "custom").strip().lower()

    if remote_provider == "aliyun_official":
        if not (req.api_key and req.api_key.strip()):
            raise HTTPException(
                status_code=400,
                detail="api_key is required for aliyun_official provider",
            )

        try:
            from app.services.transcription import get_default_engine

            engine = get_default_engine(
                provider="aliyun_official",
                api_key=req.api_key.strip(),
                model=req.remote_model,
            )
            if not engine.is_available():
                return TranscriptionProbeResponse(
                    ok=False,
                    status_code=0,
                    message="Aliyun provider is not available with current configuration.",
                )

            return TranscriptionProbeResponse(
                ok=True,
                status_code=200,
                message=(
                    "Aliyun official transcription provider is configured. "
                    "Run one transcription task to fully validate API key and model."
                ),
            )
        except Exception as exc:
            return TranscriptionProbeResponse(
                ok=False,
                status_code=0,
                message=f"Aliyun provider check failed: {exc}",
            )

    if remote_provider == "faster_whisper":
        try:
            from app.services.transcription import get_default_engine

            engine = get_default_engine(provider="faster_whisper")
            if not engine.is_available():
                return TranscriptionProbeResponse(
                    ok=False,
                    status_code=0,
                    message=(
                        "faster-whisper is not available on this host. "
                        "Please install local-asr dependencies."
                    ),
                )

            return TranscriptionProbeResponse(
                ok=True,
                status_code=200,
                message=(
                    "faster-whisper local provider is available. "
                    "Run one transcription task to fully validate runtime model loading."
                ),
            )
        except Exception as exc:
            return TranscriptionProbeResponse(
                ok=False,
                status_code=0,
                message=f"faster-whisper provider check failed: {exc}",
            )

    remote_url = (req.remote_url or "").strip().rstrip("/")
    if not remote_url:
        raise HTTPException(status_code=400, detail="remote_url is required")

    if not (remote_url.startswith("http://") or remote_url.startswith("https://")):
        raise HTTPException(
            status_code=400,
            detail="remote_url must start with http:// or https://",
        )

    headers = {"Accept": "application/json"}
    if req.api_key and req.api_key.strip():
        headers["x-api-key"] = req.api_key.strip()

    probe_url = f"{remote_url}/jobs/health-check"

    try:
        async with httpx.AsyncClient(
            timeout=10.0,
            follow_redirects=True,
            trust_env=False,
        ) as client:
            response = await client.get(probe_url, headers=headers)

        if response.status_code == 404:
            return TranscriptionProbeResponse(
                ok=True,
                status_code=response.status_code,
                message="Remote transcription service reachable. URL format looks correct.",
            )

        if response.status_code in (401, 403):
            return TranscriptionProbeResponse(
                ok=False,
                status_code=response.status_code,
                message="Server reachable, but API key is missing or invalid.",
            )

        if response.status_code in (405,):
            return TranscriptionProbeResponse(
                ok=False,
                status_code=response.status_code,
                message=(
                    "Server reachable, but endpoint method is not allowed. "
                    "Please check remote_url path."
                ),
            )

        if 200 <= response.status_code < 500:
            return TranscriptionProbeResponse(
                ok=True,
                status_code=response.status_code,
                message="Remote server responded. URL appears reachable.",
            )

        if response.status_code == 502:
            return TranscriptionProbeResponse(
                ok=False,
                status_code=response.status_code,
                message=(
                    "Gateway returned 502. Usually this means the target URL is behind "
                    "a reverse proxy with unavailable upstream, or the path is incorrect."
                ),
            )

        return TranscriptionProbeResponse(
            ok=False,
            status_code=response.status_code,
            message=f"Remote server returned {response.status_code}.",
        )
    except httpx.RequestError as exc:
        return TranscriptionProbeResponse(
            ok=False,
            status_code=0,
            message=f"Cannot connect to remote server: {exc}",
        )


@router.post("/episode/{episode_id}/transcribe", response_model=TranscribeResponse)
async def transcribe_episode(
    episode_id: int,
    req: Optional[TranscribeRequest] = None,
    force: bool = False,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id

    should_force = force
    remote_url = None
    api_key = None
    local_file_path = None
    remote_provider = None
    remote_model = None

    if req:
        should_force = req.force or force
        remote_url = req.remote_url
        api_key = req.api_key
        local_file_path = req.local_file_path
        remote_provider = req.remote_provider
        remote_model = req.remote_model

    try:
        status = await podcast_transcription_service.queue_episode_transcription(
            db=db,
            episode_id=episode_id,
            force=should_force,
            remote_url=remote_url,
            api_key=api_key,
            local_file_path=local_file_path,
            remote_provider=remote_provider,
            remote_model=remote_model,
            create_task_fn=asyncio.create_task,
        )
    except podcast_transcription_service.EpisodeNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Episode not found") from exc
    except podcast_transcription_service.TranscriptionAlreadyRunningError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return TranscribeResponse(
        status=status,
        message="Transcription started. Check episode status for progress.",
    )


async def _run_transcription(
    episode_id: int,
    audio_url: str,
    remote_url: Optional[str] = None,
    api_key: Optional[str] = None,
    local_file_path: Optional[str] = None,
    remote_provider: Optional[str] = None,
    remote_model: Optional[str] = None,
):
    await podcast_transcription_service.run_transcription_job(
        episode_id=episode_id,
        audio_url=audio_url,
        remote_url=remote_url,
        api_key=api_key,
        local_file_path=local_file_path,
        remote_provider=remote_provider,
        remote_model=remote_model,
        session_factory=AsyncSessionLocal,
        run_in_threadpool_fn=run_in_threadpool,
        audio_input_cls=AudioInput,
    )
