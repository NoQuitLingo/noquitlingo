import asyncio
import hashlib

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.config import settings
from app.core.db import get_db
from app.models.content.podcast_schemas import (
    FailTranscriptionJobRequest,
    PodcastTranscriptionJobBatchRequest,
    PodcastTranscriptionJobBatchResponse,
    PodcastTranscriptionCapability,
    PodcastTranscriptionJobResponse,
    PodcastTranscriptVersionResponse,
    SaveTranscriptionResultRequest,
    StartTranscriptionRequest,
    TranscribeResponse,
)
from app.services.content.podcast import podcast_transcription_service
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.usage.publisher_transcription import supports_publisher_transcription
from app.services.usage.service import usage_error

router = APIRouter()

DEFAULT_LOCAL_STAGING_PUBLIC_BASE_URL = "http://127.0.0.1:8000"


def _setting_or_none(value: str | None) -> str | None:
    normalized = (value or "").strip()
    return normalized or None


def _uses_remote_transcription_executor() -> bool:
    remote_url = _setting_or_none(settings.TRANSCRIPTION_REMOTE_URL)
    provider = (_setting_or_none(settings.TRANSCRIPTION_REMOTE_PROVIDER) or "").lower()
    return bool(remote_url) or provider not in {
        "",
        "disabled",
        "none",
        "sensevoice",
        "faster_whisper",
    }


def _staging_base_url() -> str:
    configured = _setting_or_none(settings.TRANSCRIPTION_STAGING_PUBLIC_BASE_URL)
    if configured:
        return configured

    if not _uses_remote_transcription_executor():
        return DEFAULT_LOCAL_STAGING_PUBLIC_BASE_URL

    raise HTTPException(
        status_code=503,
        detail="Transcription staging public base URL is not configured",
    )


def _transcription_execution_mode() -> str:
    return "remote" if _uses_remote_transcription_executor() else "local"


def _transcription_provider_name() -> str:
    provider = _setting_or_none(settings.TRANSCRIPTION_REMOTE_PROVIDER)
    if provider:
        return provider
    if _setting_or_none(settings.TRANSCRIPTION_REMOTE_URL):
        return "remote"
    return _setting_or_none(settings.TRANSCRIPTION_LOCAL_ENGINE) or "disabled"


def _transcription_provider_is_disabled() -> bool:
    if _uses_remote_transcription_executor():
        return False
    local_engine = (_setting_or_none(settings.TRANSCRIPTION_LOCAL_ENGINE) or "").lower()
    return local_engine in {"", "disabled", "none"}


def _ensure_transcription_provider_configured() -> None:
    if _transcription_provider_is_disabled():
        raise HTTPException(
            status_code=503,
            detail=(
                "Transcription provider is disabled. Configure a local or remote "
                "transcription provider to enable transcription jobs."
            ),
        )


def _job_response(job) -> PodcastTranscriptionJobResponse:
    return PodcastTranscriptionJobResponse.model_validate(job)


def _transcription_capability() -> PodcastTranscriptionCapability:
    provider = (settings.TRANSCRIPTION_REMOTE_PROVIDER or "").strip().lower()
    has_provider_key = bool(_setting_or_none(settings.TRANSCRIPTION_REMOTE_API_KEY))
    publisher_available = has_provider_key and supports_publisher_transcription(
        provider, settings.TRANSCRIPTION_REMOTE_MODEL
    )
    upload_available = (
        not _transcription_provider_is_disabled()
        and (provider != "aliyun_official" or has_provider_key)
        and (
            not _uses_remote_transcription_executor()
            or bool(_setting_or_none(settings.TRANSCRIPTION_STAGING_PUBLIC_BASE_URL))
        )
    )
    mobile_input = settings.PODCAST_MOBILE_TRANSCRIPTION_INPUT
    desktop_executor = settings.PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR
    return PodcastTranscriptionCapability(
        mobile_input=(
            "publisher_url"
            if mobile_input == "publisher_url" and publisher_available
            else "mobile_upload"
            if mobile_input == "mobile_upload" and upload_available
            else "unavailable"
        ),
        desktop_executor=(
            "unavailable"
            if desktop_executor == "server" and not publisher_available
            else desktop_executor
        ),
    )


@router.get("/transcription/capability", response_model=PodcastTranscriptionCapability)
async def get_podcast_transcription_capability(
    _user_id: str = Depends(get_current_user_id),
):
    # Choose transport independently of the paid-provider or account gates.
    return _transcription_capability()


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
    if req.executor != "desktop_local":
        _ensure_transcription_provider_configured()
    try:
        await podcast_transcription_service.ensure_episode_transcription_access(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
        )
        if req.executor == "desktop_local":
            job = await podcast_transcription_service.create_or_reuse_transcription_job(
                db=db,
                user_id=user_id,
                episode_id=episode_id,
                trigger="desktop_local",
                provider=_transcription_provider_name(),
                force=req.force,
            )
            return TranscribeResponse(
                status="pending" if job.status == "queued" else job.status,
                message="Transcription registered.",
                job_id=job.id,
            )
        publisher_mode = req.executor == "publisher_url"
        if publisher_mode:
            capability = _transcription_capability()
            if (
                capability.mobile_input != "publisher_url"
                and capability.desktop_executor != "server"
            ):
                raise usage_error(
                    "temporarily_unavailable", feature="audio_transcription"
                )
        status = await podcast_transcription_service.queue_episode_transcription(
            db=db,
            episode_id=episode_id,
            force=req.force,
            remote_url=_setting_or_none(settings.TRANSCRIPTION_REMOTE_URL),
            api_key=_setting_or_none(settings.TRANSCRIPTION_REMOTE_API_KEY),
            remote_provider=_setting_or_none(settings.TRANSCRIPTION_REMOTE_PROVIDER),
            remote_model=_setting_or_none(settings.TRANSCRIPTION_REMOTE_MODEL),
            user_id=user_id,
            trigger="publisher_url" if publisher_mode else "web",
            provider=_transcription_provider_name(),
            publisher_audio=publisher_mode,
        )
        if publisher_mode:
            # The background job may deny admission before this response is
            # serialized. Return its ID even when it is already terminal.
            jobs = (
                await podcast_transcription_service.list_latest_transcription_jobs(
                    db=db, user_id=user_id, episode_ids=[episode_id]
                )
                if status != "completed"
                else []
            )
            job = jobs[0] if jobs else None
        else:
            job = await podcast_transcription_service.get_current_transcription_job(
                db=db, user_id=user_id, episode_id=episode_id
            )
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="provider_job",
            domain="podcast_transcription",
            entity_type="episode_transcription_job",
            entity_id=str(episode_id),
            operation="queue",
            payload={
                "episode_id": episode_id,
                "force": req.force,
                "status": status,
                "execution_mode": _transcription_execution_mode(),
                "provider": _transcription_provider_name(),
                "uses_remote_url": bool(
                    _setting_or_none(settings.TRANSCRIPTION_REMOTE_URL)
                ),
                "staged_audio_upload": False,
                "provider_upload_policy": "requires_configured_provider",
            },
        )
    except podcast_transcription_service.TranscriptionAlreadyRunningError as exc:
        return TranscribeResponse(
            status=exc.status,
            message=f"Transcription already {exc.status}.",
        )
    except podcast_transcription_service.TranscriptionCapacityExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except podcast_transcription_service.EpisodeAccessDeniedError as exc:
        raise HTTPException(
            status_code=403,
            detail="Podcast episode access denied",
        ) from exc
    except podcast_transcription_service.EpisodeNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Episode not found") from exc

    return TranscribeResponse(
        status=status,
        message="Transcription queued.",
        job_id=job.id if job else None,
    )


@router.post(
    "/episode/{episode_id}/mobile-transcription-job",
    response_model=TranscribeResponse,
)
async def start_mobile_transcription_job(
    episode_id: int,
    request: Request,
    file: UploadFile = File(...),
    force: bool = Form(False),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ensure_transcription_provider_configured()
    if settings.PODCAST_MOBILE_TRANSCRIPTION_INPUT != "mobile_upload":
        raise HTTPException(
            status_code=503, detail="Podcast transcription audio uploads are disabled"
        )
    artifact = None
    artifact_owned_by_worker = False
    try:
        await podcast_transcription_service.ensure_episode_transcription_access(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
        )
        existing_job = (
            await podcast_transcription_service.get_current_transcription_job(
                db=db,
                user_id=user_id,
                episode_id=episode_id,
            )
        )
        if existing_job is not None and not force:
            return TranscribeResponse(
                status=existing_job.status,
                message=f"Transcription already {existing_job.status}.",
                job_id=existing_job.id,
            )
        artifact = (
            await podcast_transcription_service.stage_mobile_transcription_upload(
                file=file,
                episode_id=episode_id,
                user_id=user_id,
                base_url=_staging_base_url(),
                max_bytes=settings.TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES,
            )
        )
        transcription_input = (
            {"audio_url_override": artifact.audio_url}
            if _uses_remote_transcription_executor()
            else {"local_file_path": str(artifact.file_path)}
        )
        status = await podcast_transcription_service.queue_episode_transcription(
            db=db,
            episode_id=episode_id,
            force=force,
            remote_url=_setting_or_none(settings.TRANSCRIPTION_REMOTE_URL),
            api_key=_setting_or_none(settings.TRANSCRIPTION_REMOTE_API_KEY),
            remote_provider=_setting_or_none(settings.TRANSCRIPTION_REMOTE_PROVIDER),
            remote_model=_setting_or_none(settings.TRANSCRIPTION_REMOTE_MODEL),
            cleanup_file_path=artifact.file_path,
            user_id=user_id,
            trigger="mobile_upload",
            provider=_transcription_provider_name(),
            **transcription_input,
        )
        job = await podcast_transcription_service.get_current_transcription_job(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
        )
        artifact_owned_by_worker = True
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="provider_job",
            domain="podcast_transcription",
            entity_type="episode_transcription_job",
            entity_id=str(episode_id),
            operation="queue_mobile_upload",
            payload={
                "episode_id": episode_id,
                "force": force,
                "status": status,
                "execution_mode": _transcription_execution_mode(),
                "provider": _transcription_provider_name(),
                "uses_remote_url": bool(
                    _setting_or_none(settings.TRANSCRIPTION_REMOTE_URL)
                ),
                "staged_audio_upload": True,
                "provider_upload_policy": "requires_configured_provider",
            },
        )
    except podcast_transcription_service.MobileTranscriptionUploadError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except podcast_transcription_service.TranscriptionAlreadyRunningError as exc:
        if artifact is not None and not artifact_owned_by_worker:
            podcast_transcription_service.cleanup_transcription_artifact(
                artifact.file_path
            )
        return TranscribeResponse(
            status=exc.status,
            message=f"Transcription already {exc.status}.",
        )
    except podcast_transcription_service.TranscriptionCapacityExceededError as exc:
        if artifact is not None and not artifact_owned_by_worker:
            podcast_transcription_service.cleanup_transcription_artifact(
                artifact.file_path
            )
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except podcast_transcription_service.EpisodeAccessDeniedError as exc:
        if artifact is not None and not artifact_owned_by_worker:
            podcast_transcription_service.cleanup_transcription_artifact(
                artifact.file_path
            )
        raise HTTPException(
            status_code=403,
            detail="Podcast episode access denied",
        ) from exc
    except podcast_transcription_service.EpisodeNotFoundError as exc:
        if artifact is not None and not artifact_owned_by_worker:
            podcast_transcription_service.cleanup_transcription_artifact(
                artifact.file_path
            )
        raise HTTPException(status_code=404, detail="Episode not found") from exc
    except asyncio.CancelledError:
        if artifact is not None and not artifact_owned_by_worker:
            podcast_transcription_service.cleanup_transcription_artifact(
                artifact.file_path
            )
        raise
    except Exception:
        if artifact is not None and not artifact_owned_by_worker:
            podcast_transcription_service.cleanup_transcription_artifact(
                artifact.file_path
            )
        raise

    return TranscribeResponse(
        status=status,
        message="Uploaded audio queued for transcription.",
        job_id=job.id if job else None,
    )


@router.get("/transcription-artifacts/{token}")
async def get_transcription_artifact(token: str):
    try:
        file_path = podcast_transcription_service.resolve_staged_transcription_artifact(
            token
        )
    except podcast_transcription_service.TranscriptionArtifactNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Artifact not found") from exc

    return FileResponse(
        file_path,
        media_type="application/octet-stream",
        headers={"Cache-Control": "no-store"},
    )


@router.get(
    "/transcription-jobs/current",
    response_model=PodcastTranscriptionJobResponse | None,
)
async def get_current_transcription_job(
    episode_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        job = await podcast_transcription_service.get_current_transcription_job(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
        )
    except (
        podcast_transcription_service.EpisodeAccessDeniedError,
        podcast_transcription_service.EpisodeNotFoundError,
    ) as exc:
        raise HTTPException(status_code=404, detail="Episode not found") from exc
    return _job_response(job) if job else None


@router.post(
    "/transcription-jobs/batch",
    response_model=PodcastTranscriptionJobBatchResponse,
)
async def get_current_transcription_jobs_batch(
    req: PodcastTranscriptionJobBatchRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    jobs = await podcast_transcription_service.list_latest_transcription_jobs(
        db=db,
        user_id=user_id,
        episode_ids=req.episode_ids,
    )
    revisions = await podcast_transcription_service.list_transcript_versions(
        db=db, episode_ids=req.episode_ids
    )
    return PodcastTranscriptionJobBatchResponse(
        jobs={job.episode_id: _job_response(job) for job in jobs},
        transcripts={
            episode_id: PodcastTranscriptVersionResponse(
                revision=revision, available=revision != "missing"
            )
            for episode_id, revision in revisions.items()
        },
    )


@router.get(
    "/transcription-jobs/{job_id}",
    response_model=PodcastTranscriptionJobResponse,
)
async def get_transcription_job(
    job_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        job = await podcast_transcription_service.get_transcription_job(
            db=db,
            user_id=user_id,
            job_id=job_id,
        )
    except (
        podcast_transcription_service.TranscriptionJobNotFoundError,
        podcast_transcription_service.EpisodeAccessDeniedError,
        podcast_transcription_service.EpisodeNotFoundError,
    ) as exc:
        raise HTTPException(
            status_code=404, detail="Transcription job not found"
        ) from exc
    return _job_response(job)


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
    try:
        await podcast_transcription_service.save_episode_transcription_result(
            db=db,
            episode_id=episode_id,
            full_text=req.full_text,
            segments=req.segments,
        )
        transcript_text = req.full_text or ""
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="metadata_only_resource",
            domain="podcast_transcription",
            entity_type="episode_transcript",
            entity_id=str(episode_id),
            operation="save_result",
            payload={
                "episode_id": episode_id,
                "transcript_hash": hashlib.sha256(
                    transcript_text.encode("utf-8")
                ).hexdigest(),
                "transcript_bytes": len(transcript_text.encode("utf-8")),
                "segment_count": len(req.segments),
                "body_upload_policy": "never_by_default",
            },
        )
    except podcast_transcription_service.EpisodeNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Episode not found") from exc

    return TranscribeResponse(status="completed", message="Transcript saved.")


@router.post(
    "/transcription-jobs/{job_id}/result",
    response_model=TranscribeResponse,
)
async def save_transcription_job_result(
    job_id: str,
    req: SaveTranscriptionResultRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        job = await podcast_transcription_service.save_transcription_job_result(
            db=db,
            user_id=user_id,
            job_id=job_id,
            full_text=req.full_text,
            segments=req.segments,
        )
        transcript_text = req.full_text or ""
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="metadata_only_resource",
            domain="podcast_transcription",
            entity_type="episode_transcript",
            entity_id=str(job.episode_id),
            operation="save_result",
            payload={
                "episode_id": job.episode_id,
                "job_id": job.id,
                "transcript_hash": hashlib.sha256(
                    transcript_text.encode("utf-8")
                ).hexdigest(),
                "transcript_bytes": len(transcript_text.encode("utf-8")),
                "segment_count": len(req.segments),
                "body_upload_policy": "never_by_default",
            },
        )
    except (
        podcast_transcription_service.TranscriptionJobNotFoundError,
        podcast_transcription_service.EpisodeAccessDeniedError,
        podcast_transcription_service.EpisodeNotFoundError,
    ) as exc:
        raise HTTPException(
            status_code=404, detail="Transcription job not found"
        ) from exc

    return TranscribeResponse(
        status="completed",
        message="Transcript saved.",
        job_id=job.id,
    )


@router.post(
    "/transcription-jobs/{job_id}/failure",
    response_model=TranscribeResponse,
)
async def fail_desktop_local_transcription_job(
    job_id: str,
    req: FailTranscriptionJobRequest | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        job = await podcast_transcription_service.fail_desktop_local_transcription_job(
            db=db,
            user_id=user_id,
            job_id=job_id,
            error_code=req.error_code if req else None,
            error_message=req.error_message if req else None,
        )
    except (
        podcast_transcription_service.TranscriptionJobNotFoundError,
        podcast_transcription_service.EpisodeAccessDeniedError,
        podcast_transcription_service.EpisodeNotFoundError,
    ) as exc:
        raise HTTPException(
            status_code=404, detail="Transcription job not found"
        ) from exc
    except podcast_transcription_service.InvalidTranscriptionJobTransitionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return TranscribeResponse(
        status=job.status,
        message=(
            "Transcription marked as failed."
            if job.status == "failed"
            else "Transcription job is already complete."
        ),
        job_id=job.id,
    )
