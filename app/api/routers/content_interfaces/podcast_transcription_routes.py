import asyncio
import hashlib

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.config import settings
from app.core.db import get_db
from app.models.content.podcast_schemas import (
    SaveTranscriptionResultRequest,
    StartTranscriptionRequest,
    TranscribeResponse,
)
from app.services.content.podcast import podcast_transcription_service
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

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
    _ensure_transcription_provider_configured()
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

    return TranscribeResponse(status=status, message="Transcription queued.")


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
    artifact = None
    artifact_owned_by_worker = False
    try:
        await podcast_transcription_service.ensure_episode_transcription_access(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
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
        status = await podcast_transcription_service.queue_episode_transcription(
            db=db,
            episode_id=episode_id,
            force=force,
            remote_url=_setting_or_none(settings.TRANSCRIPTION_REMOTE_URL),
            api_key=_setting_or_none(settings.TRANSCRIPTION_REMOTE_API_KEY),
            remote_provider=_setting_or_none(settings.TRANSCRIPTION_REMOTE_PROVIDER),
            remote_model=_setting_or_none(settings.TRANSCRIPTION_REMOTE_MODEL),
            audio_url_override=artifact.audio_url,
            cleanup_file_path=artifact.file_path,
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
