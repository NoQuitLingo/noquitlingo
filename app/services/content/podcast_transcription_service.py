import asyncio
import logging
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.db import AsyncSessionLocal
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeedSubscription
from app.services.transcription import AudioInput

logger = logging.getLogger(__name__)

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/123.0.0.0 Safari/537.36"
)


class EpisodeNotFoundError(ValueError):
    pass


class TranscriptionAlreadyRunningError(ValueError):
    def __init__(self, status: str):
        self.status = status
        super().__init__(f"Transcription already {status}. Use force=true to restart.")


class EpisodeAccessDeniedError(PermissionError):
    pass


async def ensure_episode_transcription_access(
    *,
    db: AsyncSession,
    user_id: str,
    episode_id: int,
) -> None:
    stmt = (
        select(PodcastEpisode.id)
        .join(
            PodcastFeedSubscription,
            PodcastFeedSubscription.feed_id == PodcastEpisode.feed_id,
        )
        .where(
            PodcastEpisode.id == episode_id,
            PodcastFeedSubscription.user_id == user_id,
        )
    )
    result = await db.execute(stmt)
    if result.scalar_one_or_none() is not None:
        return

    episode = await db.get(PodcastEpisode, episode_id)
    if not episode:
        raise EpisodeNotFoundError("Episode not found")
    raise EpisodeAccessDeniedError("Podcast episode access denied")


async def save_episode_transcription_result(
    *,
    db: AsyncSession,
    episode_id: int,
    full_text: str,
    segments: list[dict[str, Any]],
) -> None:
    episode = await db.get(PodcastEpisode, episode_id)
    if not episode:
        raise EpisodeNotFoundError("Episode not found")

    episode.transcript_status = "completed"
    episode.transcript_text = full_text
    episode.transcript_segments = segments
    await db.commit()


async def queue_episode_transcription(
    *,
    db: AsyncSession,
    episode_id: int,
    force: bool = False,
    remote_url: Optional[str] = None,
    api_key: Optional[str] = None,
    local_file_path: Optional[str] = None,
    remote_provider: Optional[str] = None,
    remote_model: Optional[str] = None,
    create_task_fn: Optional[Callable[[Any], Any]] = None,
) -> str:
    episode = await db.get(PodcastEpisode, episode_id, with_for_update=True)
    if not episode:
        raise EpisodeNotFoundError("Episode not found")

    if episode.transcript_status in ("processing", "pending"):
        raise TranscriptionAlreadyRunningError(episode.transcript_status)

    episode.transcript_status = "pending"
    await db.commit()

    schedule = create_task_fn or asyncio.create_task
    schedule(
        run_transcription_job(
            episode_id=episode_id,
            audio_url=episode.audio_url,
            remote_url=remote_url,
            api_key=api_key,
            local_file_path=local_file_path,
            remote_provider=remote_provider,
            remote_model=remote_model,
        )
    )
    return "pending"


async def run_transcription_job(
    *,
    episode_id: int,
    audio_url: str,
    remote_url: Optional[str] = None,
    api_key: Optional[str] = None,
    local_file_path: Optional[str] = None,
    remote_provider: Optional[str] = None,
    remote_model: Optional[str] = None,
    session_factory: Callable[[], Any] = AsyncSessionLocal,
    run_in_threadpool_fn: Callable[..., Any] = run_in_threadpool,
    audio_input_cls: Any = AudioInput,
) -> None:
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
        async with session_factory() as db:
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
                audio_input = audio_input_cls.from_file(local_audio_path)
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
            audio_input = audio_input_cls.from_url(audio_url)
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

            audio_input = audio_input_cls.from_file(audio_path)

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
            run_in_threadpool_fn(do_transcription),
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

        async with session_factory() as db:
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
            async with session_factory() as db:
                logger.info("Episode %s writing failed status to DB", episode_id)
                await db.execute(
                    update(PodcastEpisode)
                    .where(PodcastEpisode.id == episode_id)
                    .values(transcript_status="failed")
                )
                await db.commit()
        except Exception as db_exc:
            logger.error("Failed to update status to failed: %s", db_exc)
