import asyncio
import logging
import tempfile
import time
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.config import settings
from app.core.db import AsyncSessionLocal, get_db
from app.models.content.podcast_orm import PodcastEpisode
from app.models.content.podcast_schemas import (
    TranscribeRequest,
    TranscribeResponse,
    TranscriptionProbeRequest,
    TranscriptionProbeResponse,
)
from app.services.transcription import AudioInput

from .podcast_common import BROWSER_USER_AGENT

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

    episode = await db.get(PodcastEpisode, episode_id)
    if not episode:
        raise HTTPException(status_code=404, detail="Episode not found")

    if episode.transcript_status in ("processing", "pending") and not should_force:
        raise HTTPException(
            status_code=409,
            detail=(
                f"Transcription already {episode.transcript_status}. "
                "Use force=true to restart."
            ),
        )

    if episode.transcript_status in ("processing", "pending") and should_force:
        logger.warning(
            "Force restarting transcription for episode %s (was %s)",
            episode_id,
            episode.transcript_status,
        )

    episode.transcript_status = "pending"
    await db.commit()

    asyncio.create_task(
        _run_transcription(
            episode_id,
            episode.audio_url,
            remote_url,
            api_key,
            local_file_path,
            remote_provider,
            remote_model,
        )
    )

    return TranscribeResponse(
        status="pending",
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
    import httpx
    from urllib.parse import urlparse

    started_at = time.perf_counter()
    logger.info("Starting transcription for episode %s", episode_id)

    async def run_with_heartbeat(coro, *, label: str, interval_sec: float = 15.0):
        task = asyncio.create_task(coro)
        while True:
            try:
                return await asyncio.wait_for(
                    asyncio.shield(task), timeout=interval_sec
                )
            except asyncio.TimeoutError:
                elapsed = time.perf_counter() - started_at
                logger.info(
                    "Transcription heartbeat episode=%s stage=%s elapsed=%.1fs",
                    episode_id,
                    label,
                    elapsed,
                )

    try:
        async with AsyncSessionLocal() as db:
            await db.execute(
                update(PodcastEpisode)
                .where(PodcastEpisode.id == episode_id)
                .values(transcript_status="processing")
            )
            await db.commit()
        logger.info("Episode %s status set to processing", episode_id)

        provider_name = (remote_provider or "").strip().lower()
        use_remote_audio_url = bool(remote_url) or provider_name == "aliyun_official"
        local_path = (local_file_path or "").strip()
        audio_input: Optional[AudioInput] = None
        temp_dir: Optional[Path] = None

        if local_path:
            local_audio_path = Path(local_path)
            if local_audio_path.exists() and local_audio_path.is_file():
                logger.info(
                    "Episode %s using desktop local file input: %s",
                    episode_id,
                    local_audio_path,
                )
                audio_input = AudioInput.from_file(local_audio_path)
            else:
                logger.warning(
                    "Episode %s received missing local file path: %s",
                    episode_id,
                    local_path,
                )
                local_path = ""

        if not local_path and use_remote_audio_url:
            logger.info(
                "Episode %s using URL input for provider=%s",
                episode_id,
                provider_name or "custom_remote",
            )
            audio_input = AudioInput.from_url(audio_url)
        elif not local_path:
            logger.info("Episode %s downloading audio before local ASR", episode_id)
            temp_dir = Path(tempfile.mkdtemp(prefix="podcast_transcribe_"))
            parsed_url = urlparse(audio_url)
            original_ext = Path(parsed_url.path).suffix or ".mp3"
            audio_path = temp_dir / f"audio{original_ext}"

            proxies = settings.PROXY_URL if settings.PROXY_URL else None
            async with httpx.AsyncClient(
                timeout=300.0,
                follow_redirects=True,
                proxy=proxies,
                headers={"User-Agent": BROWSER_USER_AGENT},
            ) as client:
                response = await client.get(audio_url)
                response.raise_for_status()
                with open(audio_path, "wb") as file_obj:
                    file_obj.write(response.content)
            logger.info(
                "Episode %s downloaded audio to %s (%d bytes)",
                episode_id,
                audio_path,
                audio_path.stat().st_size if audio_path.exists() else -1,
            )

            audio_input = AudioInput.from_file(audio_path)

        if audio_input is None:
            raise RuntimeError("Unable to prepare audio input for transcription")

        def do_transcription():
            from app.services.transcription import get_default_engine

            engine = get_default_engine(
                remote_url=remote_url,
                api_key=api_key,
                provider=remote_provider,
                model=remote_model,
            )
            return engine.transcribe(audio_input)

        logger.info("Episode %s starting ASR inference", episode_id)
        result = await run_with_heartbeat(
            run_in_threadpool(do_transcription),
            label="asr_inference",
            interval_sec=15.0,
        )
        logger.info(
            "Episode %s ASR inference completed with %d segments",
            episode_id,
            len(result.segments),
        )
        segments_data = [segment.to_dict() for segment in result.segments]
        logger.info(
            "Episode %s prepared segment payload (%d items)",
            episode_id,
            len(segments_data),
        )

        async with AsyncSessionLocal() as db:
            logger.info("Episode %s writing transcription result to DB", episode_id)
            await db.execute(
                update(PodcastEpisode)
                .where(PodcastEpisode.id == episode_id)
                .values(
                    transcript_status="completed",
                    transcript_text=result.full_text,
                    transcript_segments=segments_data,
                )
            )
            await db.commit()
        logger.info(
            "Episode %s status set to completed total_elapsed=%.1fs",
            episode_id,
            time.perf_counter() - started_at,
        )

        try:
            audio_input.cleanup()
            if temp_dir and temp_dir.exists():
                temp_dir.rmdir()
        except Exception as exc:
            logger.warning("Failed to cleanup temp files: %s", exc)

    except Exception as exc:
        import traceback

        logger.error(
            "Transcription failed for episode %s: %s\n%s",
            episode_id,
            exc,
            traceback.format_exc(),
        )
        try:
            async with AsyncSessionLocal() as db:
                logger.info("Episode %s writing failed status to DB", episode_id)
                await db.execute(
                    update(PodcastEpisode)
                    .where(PodcastEpisode.id == episode_id)
                    .values(transcript_status="failed")
                )
                await db.commit()
        except Exception as db_exc:
            logger.error("Failed to update status to failed: %s", db_exc)
