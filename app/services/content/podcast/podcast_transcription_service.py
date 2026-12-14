import asyncio
import json
import logging
import re
import secrets
import shutil
import tempfile
import time
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, Callable, Optional, Sequence

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import case, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.services.core.observability import ApplicationError
from app.core.db import AsyncSessionLocal
from app.core.datetime_utils import parse_datetime_string, utc_now
from app.db.upsert import for_update_kwargs_if_supported
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeedSubscription,
    PodcastTranscriptionJob,
)
from app.services.content.podcast.podcast_upstream import (
    send_upstream_request_with_retry,
)
from app.services.transcription import AudioInput
from app.services.transcription.job_limiter import (
    BoundedJobLimiter,
    JobReservation,
    transcription_job_limiter,
)

logger = logging.getLogger(__name__)

BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/123.0.0.0 Safari/537.36"
)

MOBILE_UPLOAD_ALLOWED_EXTENSIONS = {
    ".aac",
    ".m4a",
    ".mp3",
    ".mp4",
    ".ogg",
    ".opus",
    ".wav",
}
MOBILE_UPLOAD_ALLOWED_CONTENT_TYPES = {
    "application/octet-stream",
    "audio/aac",
    "audio/m4a",
    "audio/mp3",
    "audio/mp4",
    "audio/mpeg",
    "audio/ogg",
    "audio/opus",
    "audio/wav",
    "audio/x-m4a",
    "audio/x-wav",
    "video/mp4",
}
TOKEN_PATTERN = re.compile(r"^[A-Za-z0-9_-]{8,}$")
ACTIVE_JOB_STATUSES = {"queued", "running"}
TERMINAL_JOB_STATUSES = {"completed", "failed", "interrupted"}


@dataclass(frozen=True)
class StagedTranscriptionAudio:
    token: str
    file_path: Path
    audio_url: str


class EpisodeNotFoundError(ValueError):
    pass


class TranscriptionAlreadyRunningError(ValueError):
    def __init__(self, status: str):
        self.status = status
        super().__init__(f"Transcription already {status}. Use force=true to restart.")


class TranscriptionCapacityExceededError(RuntimeError):
    pass


class EpisodeAccessDeniedError(PermissionError):
    pass


class MobileTranscriptionUploadError(ValueError):
    pass


class TranscriptionArtifactNotFoundError(FileNotFoundError):
    pass


class TranscriptionJobNotFoundError(ValueError):
    pass


class InvalidTranscriptionJobTransitionError(ValueError):
    pass


def select_current_transcription_job(*, user_id: str, episode_id: int):
    return (
        select(PodcastTranscriptionJob)
        .where(
            PodcastTranscriptionJob.user_id == user_id,
            PodcastTranscriptionJob.episode_id == episode_id,
            PodcastTranscriptionJob.status.in_(tuple(ACTIVE_JOB_STATUSES)),
        )
        .order_by(PodcastTranscriptionJob.created_at.desc())
    )


async def get_current_transcription_job(
    *, db: AsyncSession, user_id: str, episode_id: int
) -> PodcastTranscriptionJob | None:
    await ensure_episode_transcription_access(
        db=db,
        user_id=user_id,
        episode_id=episode_id,
    )
    await mark_stale_transcription_jobs_interrupted(
        db=db,
        episode_ids=[episode_id],
    )
    result = await db.execute(
        select_current_transcription_job(user_id=user_id, episode_id=episode_id)
    )
    return result.scalars().first()


async def list_current_transcription_jobs(
    *, db: AsyncSession, user_id: str, episode_ids: list[int]
) -> list[PodcastTranscriptionJob]:
    if not episode_ids:
        return []
    accessible_episode_ids = await _accessible_episode_ids(
        db=db,
        user_id=user_id,
        episode_ids=episode_ids,
    )
    if not accessible_episode_ids:
        return []
    await mark_stale_transcription_jobs_interrupted(
        db=db,
        episode_ids=accessible_episode_ids,
    )
    result = await db.execute(
        select(PodcastTranscriptionJob).where(
            PodcastTranscriptionJob.user_id == user_id,
            PodcastTranscriptionJob.episode_id.in_(accessible_episode_ids),
            PodcastTranscriptionJob.status.in_(tuple(ACTIVE_JOB_STATUSES)),
        )
    )
    return list(result.scalars().all())


async def list_latest_transcription_jobs(
    *, db: AsyncSession, user_id: str, episode_ids: list[int]
) -> list[PodcastTranscriptionJob]:
    """A bounded live read, including terminal work missed while the UI was away.

    Admission still uses the active-only current-job helpers. Prefer active work
    here too, then the latest terminal attempt; never substitute another user's
    task for this user's status even though episode content is shared.
    """
    if not episode_ids:
        return []
    accessible = await _accessible_episode_ids(
        db=db, user_id=user_id, episode_ids=episode_ids
    )
    if not accessible:
        return []
    await mark_stale_transcription_jobs_interrupted(db=db, episode_ids=accessible)
    ranked = (
        select(
            PodcastTranscriptionJob.id,
            func.row_number()
            .over(
                partition_by=PodcastTranscriptionJob.episode_id,
                order_by=(
                    case(
                        (
                            PodcastTranscriptionJob.status.in_(
                                tuple(ACTIVE_JOB_STATUSES)
                            ),
                            0,
                        ),
                        else_=1,
                    ),
                    PodcastTranscriptionJob.created_at.desc(),
                    func.coalesce(
                        PodcastTranscriptionJob.completed_at,
                        PodcastTranscriptionJob.updated_at,
                    ).desc(),
                    PodcastTranscriptionJob.id.desc(),
                ),
            )
            .label("rank"),
        )
        .where(
            PodcastTranscriptionJob.user_id == user_id,
            PodcastTranscriptionJob.episode_id.in_(accessible),
        )
        .subquery()
    )
    result = await db.execute(
        select(PodcastTranscriptionJob)
        .join(ranked, ranked.c.id == PodcastTranscriptionJob.id)
        .where(ranked.c.rank == 1)
        .order_by(PodcastTranscriptionJob.episode_id)
    )
    return list(result.scalars().all())


async def list_transcript_versions(
    *, db: AsyncSession, episode_ids: list[int]
) -> dict[int, str]:
    """Shared episode content has the same authenticated access as /player.

    Task ownership/subscription checks remain separate. Do not materialize a
    subtitle JSON payload just to discover whether a cached copy changed.
    """
    if not episode_ids:
        return {}
    result = await db.execute(
        select(PodcastEpisode.id, PodcastEpisode.transcript_revision).where(
            PodcastEpisode.id.in_(episode_ids)
        )
    )
    return {episode_id: revision for episode_id, revision in result}


async def get_transcription_job(
    *, db: AsyncSession, user_id: str, job_id: str
) -> PodcastTranscriptionJob:
    job = await db.get(PodcastTranscriptionJob, job_id)
    if job is None or job.user_id != user_id:
        raise TranscriptionJobNotFoundError("Transcription job not found")
    await ensure_episode_transcription_access(
        db=db,
        user_id=user_id,
        episode_id=job.episode_id,
    )
    interrupted_count = await mark_stale_transcription_jobs_interrupted(
        db=db,
        episode_ids=[job.episode_id],
    )
    if interrupted_count:
        await db.refresh(job)
    return job


async def create_or_reuse_transcription_job(
    *,
    db: AsyncSession,
    user_id: str,
    episode_id: int,
    trigger: str | None = None,
    provider: str | None = None,
    force: bool = False,
    commit: bool = True,
) -> PodcastTranscriptionJob:
    await ensure_episode_transcription_access(
        db=db,
        user_id=user_id,
        episode_id=episode_id,
    )

    existing = await get_current_transcription_job(
        db=db,
        user_id=user_id,
        episode_id=episode_id,
    )
    if existing is not None and not force:
        return existing

    now = utc_now()
    if existing is not None and force:
        existing.status = "interrupted"
        existing.error_code = "replaced"
        existing.error_message = "Replaced by a new transcription job."
        existing.completed_at = now

    job = PodcastTranscriptionJob(
        user_id=user_id,
        episode_id=episode_id,
        status="queued",
        trigger=trigger,
        provider=provider,
        created_at=now,
        updated_at=now,
    )
    db.add(job)
    if commit:
        await db.commit()
        await db.refresh(job)
    else:
        await db.flush()
    return job


async def _repair_episode_statuses_after_stale_jobs(
    *,
    db: AsyncSession,
    episode_ids: Sequence[int],
) -> None:
    normalized_episode_ids = list(dict.fromkeys(int(value) for value in episode_ids))
    if not normalized_episode_ids:
        return

    active_result = await db.execute(
        select(
            PodcastTranscriptionJob.episode_id,
            PodcastTranscriptionJob.status,
        ).where(
            PodcastTranscriptionJob.episode_id.in_(normalized_episode_ids),
            PodcastTranscriptionJob.status.in_(tuple(ACTIVE_JOB_STATUSES)),
        )
    )
    running_episode_ids: set[int] = set()
    queued_episode_ids: set[int] = set()
    for active_episode_id, active_status in active_result.all():
        normalized_id = int(active_episode_id)
        if active_status == "running":
            running_episode_ids.add(normalized_id)
            queued_episode_ids.discard(normalized_id)
        elif normalized_id not in running_episode_ids:
            queued_episode_ids.add(normalized_id)

    artifact_result = await db.execute(
        select(
            PodcastEpisode.id,
            PodcastEpisode.transcript_text.is_not(None),
            PodcastEpisode.transcript_segments.is_not(None),
        ).where(PodcastEpisode.id.in_(normalized_episode_ids))
    )
    status_episode_ids: dict[str, list[int]] = {
        "pending": [],
        "processing": [],
        "completed": [],
        "failed": [],
    }
    for current_episode_id, has_text, has_segments in artifact_result.all():
        normalized_id = int(current_episode_id)
        if normalized_id in running_episode_ids:
            status = "processing"
        elif normalized_id in queued_episode_ids:
            status = "pending"
        elif has_text and has_segments:
            status = "completed"
        else:
            status = "failed"
        status_episode_ids[status].append(normalized_id)

    for status, matching_episode_ids in status_episode_ids.items():
        if not matching_episode_ids:
            continue
        await db.execute(
            update(PodcastEpisode)
            .where(
                PodcastEpisode.id.in_(matching_episode_ids),
                PodcastEpisode.transcript_status.in_(("pending", "processing")),
            )
            .values(transcript_status=status)
        )


async def mark_stale_transcription_jobs_interrupted(
    *,
    db: AsyncSession,
    stale_after_seconds: int | None = None,
    user_id: str | None = None,
    episode_ids: Sequence[int] | None = None,
) -> int:
    from app.services.core.deployment_runtime import current

    deployment = current()
    if deployment is not None and deployment.peers():
        # Neither a live peer nor an uncertain crashed peer is evidence that
        # its accepted provider/native work may be interrupted or resubmitted.
        return 0
    threshold = utc_now() - timedelta(
        seconds=stale_after_seconds or settings.TRANSCRIPTION_JOB_STALE_AFTER_SECONDS
    )
    conditions = [
        PodcastTranscriptionJob.status.in_(tuple(ACTIVE_JOB_STATUSES)),
        PodcastTranscriptionJob.updated_at < threshold,
    ]
    if user_id is not None:
        conditions.append(PodcastTranscriptionJob.user_id == user_id)
    normalized_episode_ids = (
        list(dict.fromkeys(int(value) for value in episode_ids))
        if episode_ids is not None
        else None
    )
    if normalized_episode_ids == []:
        return 0
    if normalized_episode_ids is not None:
        conditions.append(
            PodcastTranscriptionJob.episode_id.in_(normalized_episode_ids)
        )

    now = utc_now()
    result = await db.execute(
        update(PodcastTranscriptionJob)
        .where(*conditions)
        .values(
            status="interrupted",
            error_code="stale",
            error_message="Transcription job stopped reporting progress.",
            completed_at=now,
            updated_at=now,
        )
        .returning(PodcastTranscriptionJob.episode_id)
        .execution_options(synchronize_session="fetch")
    )
    affected_episode_ids = [int(value) for value in result.scalars().all()]
    if not affected_episode_ids:
        return 0

    await _repair_episode_statuses_after_stale_jobs(
        db=db,
        episode_ids=affected_episode_ids,
    )
    await db.commit()
    return len(affected_episode_ids)


async def save_transcription_job_result(
    *,
    db: AsyncSession,
    user_id: str,
    job_id: str,
    full_text: str,
    segments: list[dict[str, Any]],
) -> PodcastTranscriptionJob:
    job = await get_transcription_job(db=db, user_id=user_id, job_id=job_id)
    await save_episode_transcription_result(
        db=db,
        episode_id=job.episode_id,
        full_text=full_text,
        segments=segments,
        commit=False,
    )
    now = utc_now()
    job.status = "completed"
    job.error_code = None
    job.error_message = None
    job.completed_at = now
    job.updated_at = now
    await db.commit()
    await db.refresh(job)
    return job


async def fail_desktop_local_transcription_job(
    *,
    db: AsyncSession,
    user_id: str,
    job_id: str,
    error_code: str | None = None,
    error_message: str | None = None,
) -> PodcastTranscriptionJob:
    job = await get_transcription_job(db=db, user_id=user_id, job_id=job_id)
    if job.trigger != "desktop_local":
        raise InvalidTranscriptionJobTransitionError(
            "Only desktop-local transcription jobs accept client failure reports"
        )
    if job.status in TERMINAL_JOB_STATUSES:
        return job
    if job.status not in ACTIVE_JOB_STATUSES:
        raise InvalidTranscriptionJobTransitionError(
            "Transcription job cannot transition to failed"
        )

    episode = await db.get(PodcastEpisode, job.episode_id)
    if episode is None:
        raise EpisodeNotFoundError("Episode not found")

    now = utc_now()
    normalized_error_code = (error_code or "").strip()
    normalized_error_message = (error_message or "").strip()
    job.status = "failed"
    job.error_code = normalized_error_code or "desktop_local_executor_failed"
    job.error_message = normalized_error_message or (
        "Desktop local transcription failed before saving a result."
    )
    job.completed_at = now
    job.updated_at = now
    episode.transcript_status = "failed"
    await db.commit()
    await db.refresh(job)
    return job


async def _accessible_episode_ids(
    *, db: AsyncSession, user_id: str, episode_ids: list[int]
) -> list[int]:
    result = await db.execute(
        select(PodcastEpisode.id)
        .join(
            PodcastFeedSubscription,
            PodcastFeedSubscription.feed_id == PodcastEpisode.feed_id,
        )
        .where(
            PodcastEpisode.id.in_(episode_ids),
            PodcastFeedSubscription.user_id == user_id,
        )
    )
    return list(result.scalars().all())


async def _update_job_status(
    *,
    db: AsyncSession,
    job_id: str | None,
    status: str,
    error_code: str | None = None,
    error_message: str | None = None,
    completed: bool = False,
) -> None:
    if not job_id:
        return
    now = utc_now()
    values: dict[str, Any] = {
        "status": status,
        "updated_at": now,
        "error_code": error_code,
        "error_message": error_message,
    }
    if status == "running":
        values["started_at"] = now
    if completed:
        values["completed_at"] = now
    await db.execute(
        update(PodcastTranscriptionJob)
        .where(PodcastTranscriptionJob.id == job_id)
        .values(**values)
    )


async def _heartbeat_job(*, db: AsyncSession, job_id: str | None) -> None:
    if not job_id:
        return
    await db.execute(
        update(PodcastTranscriptionJob)
        .where(
            PodcastTranscriptionJob.id == job_id,
            PodcastTranscriptionJob.status.in_(tuple(ACTIVE_JOB_STATUSES)),
        )
        .values(updated_at=utc_now())
    )


def _get_transcription_upload_dir(upload_dir: Path | str | None = None) -> Path:
    if upload_dir is not None:
        return Path(upload_dir)
    if settings.TRANSCRIPTION_STAGING_DIR.strip():
        return Path(settings.TRANSCRIPTION_STAGING_DIR)
    return settings.USER_HOME / "transcription_uploads"


def _metadata_path_for(file_path: Path) -> Path:
    return file_path.with_name(f"{file_path.stem}.json")


def _artifact_url(*, base_url: str, token: str) -> str:
    normalized_base = base_url.strip().rstrip("/")
    if not normalized_base:
        raise MobileTranscriptionUploadError("Missing public staging base URL")
    return f"{normalized_base}/api/podcast/transcription-artifacts/{token}"


def cleanup_transcription_artifact(file_path: str | Path) -> None:
    path = Path(file_path)
    metadata_path = _metadata_path_for(path)
    try:
        path.unlink(missing_ok=True)
    except TypeError:
        if path.exists():
            path.unlink()
    try:
        metadata_path.unlink(missing_ok=True)
    except TypeError:
        if metadata_path.exists():
            metadata_path.unlink()


def _append_bytes_to_file(file_path: Path, chunk: bytes) -> None:
    with open(file_path, "ab") as file_obj:
        file_obj.write(chunk)


async def stage_mobile_transcription_upload(
    *,
    file: Any,
    episode_id: int,
    user_id: str,
    base_url: str,
    upload_dir: Path | str | None = None,
    max_bytes: int | None = None,
    token_factory: Callable[[], str] | None = None,
    ttl_seconds: int | None = None,
) -> StagedTranscriptionAudio:
    filename = Path((getattr(file, "filename", "") or "").strip()).name
    extension = Path(filename).suffix.lower()
    if extension not in MOBILE_UPLOAD_ALLOWED_EXTENSIONS:
        raise MobileTranscriptionUploadError("Unsupported audio file extension")

    content_type = (getattr(file, "content_type", "") or "").strip().lower()
    if content_type and content_type not in MOBILE_UPLOAD_ALLOWED_CONTENT_TYPES:
        raise MobileTranscriptionUploadError("Unsupported audio content type")

    limit = max_bytes or settings.TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES
    if limit <= 0:
        raise MobileTranscriptionUploadError("Invalid mobile upload size limit")

    token = (token_factory or (lambda: secrets.token_urlsafe(32)))()
    if not TOKEN_PATTERN.fullmatch(token):
        raise MobileTranscriptionUploadError("Invalid staging token")

    root = _get_transcription_upload_dir(upload_dir)
    await run_in_threadpool(root.mkdir, parents=True, exist_ok=True)
    file_path = root / f"{token}{extension}"
    metadata_path = _metadata_path_for(file_path)

    total_bytes = 0
    try:
        with open(file_path, "wb") as file_obj:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > limit:
                    raise MobileTranscriptionUploadError(
                        "Uploaded audio file is too large"
                    )
                await run_in_threadpool(file_obj.write, chunk)
    except BaseException:
        cleanup_transcription_artifact(file_path)
        raise

    if total_bytes <= 0:
        cleanup_transcription_artifact(file_path)
        raise MobileTranscriptionUploadError("Uploaded audio file is empty")

    expires_at = utc_now() + timedelta(
        seconds=ttl_seconds or settings.TRANSCRIPTION_STAGING_TTL_SECONDS
    )
    metadata = {
        "token": token,
        "filename": file_path.name,
        "original_filename": filename,
        "content_type": content_type,
        "episode_id": episode_id,
        "user_id": user_id,
        "size_bytes": total_bytes,
        "created_at": utc_now().isoformat(),
        "expires_at": expires_at.isoformat(),
    }
    try:
        await run_in_threadpool(
            metadata_path.write_text,
            json.dumps(metadata, ensure_ascii=True),
            encoding="utf-8",
        )
    except BaseException:
        cleanup_transcription_artifact(file_path)
        raise

    from app.services.core.account_write_guard import (
        is_erased_subject,
        account_deleted_error,
    )

    if is_erased_subject(user_id):
        cleanup_transcription_artifact(file_path)
        raise account_deleted_error()
    return StagedTranscriptionAudio(
        token=token,
        file_path=file_path,
        audio_url=_artifact_url(base_url=base_url, token=token),
    )


def resolve_staged_transcription_artifact(
    token: str,
    *,
    upload_dir: Path | str | None = None,
) -> Path:
    normalized_token = (token or "").strip()
    if not TOKEN_PATTERN.fullmatch(normalized_token):
        raise TranscriptionArtifactNotFoundError("Artifact not found")

    root = _get_transcription_upload_dir(upload_dir)
    metadata_path = root / f"{normalized_token}.json"
    if not metadata_path.exists():
        raise TranscriptionArtifactNotFoundError("Artifact not found")

    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise TranscriptionArtifactNotFoundError("Artifact not found") from exc

    expires_at = parse_datetime_string(metadata.get("expires_at"))
    filename = Path(str(metadata.get("filename") or "")).name
    if not filename:
        raise TranscriptionArtifactNotFoundError("Artifact not found")

    file_path = root / filename
    if expires_at is not None and expires_at <= utc_now():
        cleanup_transcription_artifact(file_path)
        raise TranscriptionArtifactNotFoundError("Artifact expired")
    if not file_path.exists() or not file_path.is_file():
        raise TranscriptionArtifactNotFoundError("Artifact not found")
    return file_path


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

    existing_episode_id = await db.scalar(
        select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id)
    )
    if existing_episode_id is None:
        raise EpisodeNotFoundError("Episode not found")
    raise EpisodeAccessDeniedError("Podcast episode access denied")


async def save_episode_transcription_result(
    *,
    db: AsyncSession,
    episode_id: int,
    full_text: str,
    segments: list[dict[str, Any]],
    commit: bool = True,
) -> None:
    episode = await db.get(PodcastEpisode, episode_id)
    if not episode:
        raise EpisodeNotFoundError("Episode not found")

    episode.transcript_status = "completed"
    episode.transcript_text = full_text
    episode.transcript_segments = segments
    episode.transcript_revision = secrets.token_hex(32) if segments else "missing"
    if commit:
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
    audio_url_override: Optional[str] = None,
    cleanup_file_path: Optional[str | Path] = None,
    user_id: Optional[str] = None,
    trigger: Optional[str] = None,
    provider: Optional[str] = None,
    publisher_audio: bool = False,
    create_task_fn: Optional[Callable[[Any], Any]] = None,
    run_job_fn: Optional[Callable[..., Any]] = None,
    job_limiter: Optional[BoundedJobLimiter] = None,
) -> str:
    if publisher_audio and (
        not user_id
        or audio_url_override is not None
        or local_file_path is not None
        or cleanup_file_path is not None
    ):
        raise ValueError("Publisher jobs require an owner and the stored enclosure")

    job_id: str | None = None
    existing_job: PodcastTranscriptionJob | None = None
    if user_id:
        existing_job = await get_current_transcription_job(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
        )
        if existing_job is not None and not force:
            return existing_job.status

    episode = await db.get(
        PodcastEpisode,
        episode_id,
        **for_update_kwargs_if_supported(db),
    )
    if not episode:
        raise EpisodeNotFoundError("Episode not found")

    original_status = episode.transcript_status
    if publisher_audio and original_status == "completed" and not force:
        return original_status
    if episode.transcript_status in ("processing", "pending"):
        raise TranscriptionAlreadyRunningError(episode.transcript_status)

    limiter = job_limiter or transcription_job_limiter
    reservation = limiter.try_reserve()
    if reservation is None:
        raise TranscriptionCapacityExceededError(
            "Transcription capacity is full. Try again later."
        )

    try:
        if user_id:
            job = await create_or_reuse_transcription_job(
                db=db,
                user_id=user_id,
                episode_id=episode_id,
                trigger=trigger,
                provider=provider,
                force=force,
                commit=not publisher_audio,
            )
            job_id = job.id
        episode.transcript_status = "pending"
        await db.commit()
    except BaseException:
        try:
            rollback = getattr(db, "rollback", None)
            if callable(rollback):
                await rollback()
        finally:
            episode.transcript_status = original_status
            await reservation.release()
        raise

    schedule = create_task_fn or asyncio.create_task
    run_job = run_job_fn or run_transcription_job
    job_coro = None
    try:
        job_coro = run_job(
            episode_id=episode_id,
            audio_url=audio_url_override or episode.audio_url,
            remote_url=remote_url,
            api_key=api_key,
            local_file_path=local_file_path,
            remote_provider=remote_provider,
            remote_model=remote_model,
            cleanup_file_path=str(cleanup_file_path) if cleanup_file_path else None,
            job_reservation=reservation,
            job_id=job_id,
            **(
                {
                    "publisher_audio": True,
                    "rss_duration_seconds": episode.rss_duration_seconds,
                }
                if publisher_audio
                else {}
            ),
        )
        schedule(job_coro)
    except BaseException:
        close = getattr(job_coro, "close", None) if job_coro is not None else None
        if callable(close):
            close()
        try:
            episode.transcript_status = original_status
            await db.commit()
        finally:
            await reservation.release()
        raise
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
    cleanup_file_path: Optional[str] = None,
    session_factory: Callable[[], Any] = AsyncSessionLocal,
    run_in_threadpool_fn: Callable[..., Any] = run_in_threadpool,
    audio_input_cls: Any = AudioInput,
    job_reservation: JobReservation | None = None,
    job_id: str | None = None,
    publisher_audio: bool = False,
    rss_duration_seconds: int | None = None,
) -> None:
    from urllib.parse import urlparse

    audio_input: Optional[AudioInput] = None
    temp_dir: Optional[Path] = None
    failed_status = (
        case(
            (PodcastEpisode.transcript_revision != "missing", "completed"),
            else_="failed",
        )
        if publisher_audio
        else "failed"
    )

    try:
        if job_reservation is not None:
            await job_reservation.wait_for_start()

        started_at = time.perf_counter()
        logger.info("Starting transcription for episode %s", episode_id)

        async def run_with_heartbeat(coro, *, label: str, interval_sec: float = 15.0):
            task = asyncio.create_task(coro)
            try:
                while True:
                    done, _pending = await asyncio.wait({task}, timeout=interval_sec)
                    if task in done:
                        return await task
                    elapsed = time.perf_counter() - started_at
                    async with session_factory() as db:
                        await _heartbeat_job(db=db, job_id=job_id)
                        await db.commit()
                    logger.info(
                        "Transcription heartbeat episode=%s stage=%s elapsed=%.1fs",
                        episode_id,
                        label,
                        elapsed,
                    )
            finally:
                if not task.done():
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)

        async with session_factory() as db:
            await _update_job_status(db=db, job_id=job_id, status="running")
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

        if not publisher_audio and local_path:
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

        if not publisher_audio and not local_path and use_remote_audio_url:
            logger.info(
                "Episode %s using URL input for provider=%s",
                episode_id,
                provider_name or "custom_remote",
            )
            audio_input = audio_input_cls.from_url(audio_url)
        elif not publisher_audio and not local_path:
            logger.info("Episode %s downloading audio before local ASR", episode_id)
            temp_dir = Path(tempfile.mkdtemp(prefix="podcast_transcribe_"))
            parsed_url = urlparse(audio_url)
            original_ext = Path(parsed_url.path).suffix or ".mp3"
            audio_path = temp_dir / f"audio{original_ext}"

            upstream_client = None
            upstream_response = None
            try:
                await run_in_threadpool_fn(audio_path.write_bytes, b"")
                (
                    upstream_client,
                    upstream_response,
                ) = await send_upstream_request_with_retry(
                    method="GET",
                    audio_url=audio_url,
                    headers={
                        "Accept-Encoding": "identity",
                        "User-Agent": BROWSER_USER_AGENT,
                    },
                    episode_id=episode_id,
                )
                upstream_response.raise_for_status()
                async for chunk in upstream_response.aiter_bytes():
                    if chunk:
                        await run_in_threadpool_fn(
                            _append_bytes_to_file,
                            audio_path,
                            chunk,
                        )
            finally:
                if upstream_response is not None:
                    await upstream_response.aclose()
                if upstream_client is not None:
                    await upstream_client.aclose()
            logger.info(
                "Episode %s downloaded audio to %s (%d bytes)",
                episode_id,
                audio_path,
                audio_path.stat().st_size if audio_path.exists() else -1,
            )

            audio_input = audio_input_cls.from_file(audio_path)

        def do_transcription():
            if audio_input is None:
                raise RuntimeError("Unable to prepare audio input for transcription")
            from app.services.transcription import get_default_engine

            engine = get_default_engine(
                remote_url=remote_url,
                api_key=api_key,
                provider=remote_provider,
                model=remote_model,
            )
            from app.services.usage.media import metered_transcribe_sync

            return metered_transcribe_sync(engine, audio_input)

        logger.info("Episode %s starting ASR inference", episode_id)
        from app.services.usage.media import media_job_scope
        from app.services.usage.runtime import get_usage_runtime

        owner = None
        if job_id and (publisher_audio or get_usage_runtime().hosted):
            async with session_factory() as db:
                owner = await db.scalar(
                    select(PodcastTranscriptionJob.user_id).where(
                        PodcastTranscriptionJob.id == job_id,
                        PodcastTranscriptionJob.episode_id == episode_id,
                    )
                )
                if publisher_audio and owner:
                    await ensure_episode_transcription_access(
                        db=db, user_id=owner, episode_id=episode_id
                    )
        if publisher_audio:
            from app.services.usage.publisher_transcription import (
                transcribe_publisher_episode,
            )

            result = await run_with_heartbeat(
                transcribe_publisher_episode(
                    episode_id=episode_id,
                    url=audio_url,
                    rss_duration_seconds=rss_duration_seconds,
                    owner=owner,
                    job_id=job_id,
                ),
                label="asr_inference",
            )
        else:
            async with media_job_scope(owner, f"podcast:{job_id}" if job_id else None):
                result = await run_with_heartbeat(
                    run_in_threadpool_fn(do_transcription),
                    label="asr_inference",
                )
        logger.info(
            "Episode %s ASR inference completed with %d segments",
            episode_id,
            len(result.segments),
        )
        segments_data = [segment.to_dict() for segment in result.segments]
        # Some engines report the recognized language only on the result.
        if language := getattr(result, "language", None):
            for segment in segments_data:
                if not segment.get("language"):
                    segment["language"] = language
        logger.info(
            "Episode %s prepared segment payload (%d items)",
            episode_id,
            len(segments_data),
        )

        async with session_factory() as db:
            logger.info("Episode %s writing transcription result to DB", episode_id)
            await _update_job_status(
                db=db,
                job_id=job_id,
                status="completed",
                completed=True,
            )
            await db.execute(
                update(PodcastEpisode)
                .where(PodcastEpisode.id == episode_id)
                .values(
                    transcript_status="completed",
                    transcript_text=result.full_text,
                    transcript_segments=segments_data,
                    transcript_revision=secrets.token_hex(32)
                    if segments_data
                    else "missing",
                )
            )
            await db.commit()
        logger.info(
            "Episode %s status set to completed total_elapsed=%.1fs",
            episode_id,
            time.perf_counter() - started_at,
        )

    except asyncio.CancelledError:
        logger.info("Transcription cancelled for episode %s", episode_id)
        try:
            async with session_factory() as db:
                await _update_job_status(
                    db=db,
                    job_id=job_id,
                    status="interrupted",
                    error_code="cancelled",
                    error_message="Transcription job was cancelled.",
                    completed=True,
                )
                await db.execute(
                    update(PodcastEpisode)
                    .where(PodcastEpisode.id == episode_id)
                    .values(transcript_status=failed_status)
                )
                await db.commit()
        except Exception as db_exc:
            logger.error(
                "Failed to update cancelled transcription to failed: %s", db_exc
            )
        raise
    except Exception as exc:
        if publisher_audio:
            logger.info(
                "podcast.transcription.publisher_failed episode_id=%s error=%s",
                episode_id,
                exc.code if isinstance(exc, ApplicationError) else type(exc).__name__,
            )
        else:
            logger.exception("Transcription failed for episode %s", episode_id)
        try:
            async with session_factory() as db:
                logger.info("Episode %s writing failed status to DB", episode_id)
                await _update_job_status(
                    db=db,
                    job_id=job_id,
                    status="failed",
                    error_code=exc.code
                    if isinstance(exc, ApplicationError)
                    and (publisher_audio or exc.code.startswith("usage."))
                    else "transcription_failed",
                    error_message=(
                        exc.safe_message
                        if isinstance(exc, ApplicationError)
                        else "Transcription could not be completed."
                        if publisher_audio
                        else str(exc)
                    ),
                    completed=True,
                )
                await db.execute(
                    update(PodcastEpisode)
                    .where(PodcastEpisode.id == episode_id)
                    .values(transcript_status=failed_status)
                )
                await db.commit()
        except Exception as db_exc:
            logger.error("Failed to update status to failed: %s", db_exc)
    finally:
        if job_reservation is not None:
            await job_reservation.release()
        try:
            if audio_input is not None:
                audio_input.cleanup()
            if temp_dir and temp_dir.exists():
                await run_in_threadpool_fn(shutil.rmtree, temp_dir)
        except Exception as exc:
            logger.warning("Failed to cleanup temp files: %s", exc)
        if cleanup_file_path:
            try:
                await run_in_threadpool_fn(
                    cleanup_transcription_artifact,
                    cleanup_file_path,
                )
            except Exception as cleanup_exc:
                logger.warning(
                    "Failed to cleanup transcription artifact %s: %s",
                    cleanup_file_path,
                    cleanup_exc,
                )
