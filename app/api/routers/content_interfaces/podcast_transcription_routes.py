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
    PodcastTranscriptionJobResponse,
    PodcastTranscriptVersionResponse,
    SaveTranscriptionResultRequest,
    StartTranscriptionRequest,
    TranscribeResponse,
)
from app.services.content.podcast import podcast_transcription_service
from app.services.content.podcast.transcription_capabilities import (
    transcription_capability,
    transcription_provider_is_disabled,
    uses_remote_transcription_executor,
)
from app.services.core.feature_access import require_feature
from app.services.core.observability import ApplicationError
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter()

DEFAULT_LOCAL_STAGING_PUBLIC_BASE_URL = "http://127.0.0.1:8000"


def _setting_or_none(value: str | None) -> str | None:
    normalized = (value or "").strip()
    return normalized or None


def _transport_unavailable(message: str) -> ApplicationError:
    return ApplicationError(
        code="feature.unavailable", status_code=503, safe_message=message, expected=True
    )


def _mobile_upload_base_url(user_id: str) -> str:
    configured = _setting_or_none(settings.TRANSCRIPTION_STAGING_PUBLIC_BASE_URL)
    routes = transcription_capability(settings, user_id=user_id)
    if routes.mobile_input == "mobile_upload":
        return configured or DEFAULT_LOCAL_STAGING_PUBLIC_BASE_URL

    if (
        settings.PODCAST_MOBILE_TRANSCRIPTION_INPUT == "mobile_upload"
        and not configured
        and uses_remote_transcription_executor(settings)
    ):
        raise _transport_unavailable(
            "Transcription staging public base URL is not configured"
        )
    raise _transport_unavailable("Podcast transcription audio uploads are disabled")


def _transcription_execution_mode() -> str:
    return "remote" if uses_remote_transcription_executor(settings) else "local"


def _transcription_provider_name() -> str:
    provider = _setting_or_none(settings.TRANSCRIPTION_REMOTE_PROVIDER)
    if provider:
        return provider
    if _setting_or_none(settings.TRANSCRIPTION_REMOTE_URL):
        return "remote"
    return _setting_or_none(settings.TRANSCRIPTION_LOCAL_ENGINE) or "disabled"


def _ensure_transcription_provider_configured() -> None:
    if transcription_provider_is_disabled(settings):
        raise _transport_unavailable("Transcription provider is disabled")


def _job_response(job) -> PodcastTranscriptionJobResponse:
    return PodcastTranscriptionJobResponse.model_validate(job)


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
    require_feature(user_id, "podcast_transcription")
    publisher_mode = req.executor == "publisher_url"
    if req.executor == "server":
        # This is the direct server job, not the connected Desktop publisher route.
        if user_id.startswith("local:"):
            raise _transport_unavailable("Server transcription is unavailable")
        _ensure_transcription_provider_configured()
    else:
        routes = transcription_capability(settings, user_id=user_id)
        if publisher_mode:
            if (
                routes.mobile_input != "publisher_url"
                and routes.desktop_executor != "server"
            ):
                raise _transport_unavailable("Publisher transcription is unavailable")
        elif routes.desktop_executor != "desktop_local":
            raise _transport_unavailable("Desktop transcription is unavailable")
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
    require_feature(user_id, "podcast_transcription")
    base_url = _mobile_upload_base_url(user_id)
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
                base_url=base_url,
                max_bytes=settings.TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES,
            )
        )
        transcription_input = (
            {"audio_url_override": artifact.audio_url}
            if uses_remote_transcription_executor(settings)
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
    require_feature(user_id, "podcast_transcription")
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
    require_feature(user_id, "podcast_transcription")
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
