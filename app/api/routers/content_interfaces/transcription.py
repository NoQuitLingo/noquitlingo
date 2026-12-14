"""
Transcription Service API Router.

Exposes endpoints to accept transcription requests from remote clients.
This instance can act as a GPU worker for other instances.
"""

import asyncio
import ipaddress
import logging
import shutil
import tempfile
from asyncio import CancelledError
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Any, Optional
from urllib.parse import urlparse
from uuid import uuid4

from fastapi import (
    APIRouter,
    Header,
    HTTPException,
    UploadFile,
    File,
    Depends,
    Form,
    Request,
)
from fastapi.concurrency import run_in_threadpool

from app.config import settings
from app.services.transcription import (
    AudioInput,
    BaseTranscriptionEngine,
    TranscriptionError,
    get_default_engine,
)
from app.services.transcription.job_limiter import (
    JobReservation,
    transcription_job_limiter,
)
from app.services.transcription.playback_audio_repair import (
    prepare_persistent_playback_audio,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/transcribe", tags=["transcription"])

# Keep finished jobs for a limited time for client polling.
JOB_TTL = timedelta(hours=6)
LOCAL_RUNTIME_API_KEY_SENTINEL = "__local_loopback_runtime__"
TRANSCRIPTION_RUNTIME_UNAVAILABLE_CODE = "transcription_runtime_unavailable"


class _JobStatus:
    PENDING = "pending"
    PROCESSING = "processing"
    COMPLETED = "completed"
    FAILED = "failed"


_jobs: dict[str, dict[str, Any]] = {}
_jobs_lock = asyncio.Lock()


def _save_upload_to_path(source_file: Any, destination: Path) -> None:
    with open(destination, "wb") as buffer:
        shutil.copyfileobj(source_file, buffer)


def _cleanup_temp_dir(temp_dir: Path) -> None:
    shutil.rmtree(temp_dir, ignore_errors=True)


async def _save_upload_file(source_file: Any, destination: Path) -> None:
    def save_upload() -> None:
        _save_upload_to_path(source_file, destination)

    save_upload.__name__ = "_save_upload_to_path"
    await run_in_threadpool(save_upload)


def _normalize_origin(origin: str) -> str | None:
    raw = (origin or "").strip()
    if not raw:
        return None

    try:
        parsed = urlparse(raw)
    except Exception:
        return None

    if parsed.scheme not in {"http", "https", "exp"}:
        return None
    if not parsed.netloc:
        return None

    return f"{parsed.scheme}://{parsed.netloc}"


def _is_local_host(host: str | None) -> bool:
    if not host:
        return False

    if host.lower() == "localhost":
        return True

    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False

    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        mapped = address.ipv4_mapped
        return mapped.is_loopback or mapped.is_unspecified

    return address.is_loopback or address.is_unspecified


def _is_loopback_origin(origin: str | None) -> bool:
    normalized = _normalize_origin(origin or "")
    if not normalized:
        return False

    try:
        parsed = urlparse(normalized)
    except Exception:
        return False

    return _is_local_host(parsed.hostname)


def _is_local_runtime_request(request: Request) -> bool:
    request_origin = _normalize_origin(request.headers.get("origin", ""))
    request_base_origin = _normalize_origin(str(request.base_url))
    request_client_host = request.client.host if request.client else None

    if not (
        _is_loopback_origin(request_base_origin) and _is_local_host(request_client_host)
    ):
        return False

    if not request_origin:
        return True

    return _is_loopback_origin(request_origin)


async def _cleanup_expired_jobs() -> None:
    cutoff = datetime.now(timezone.utc) - JOB_TTL
    async with _jobs_lock:
        expired_job_ids: list[str] = []
        for job_id, payload in _jobs.items():
            timestamp = payload.get("updated_at", payload.get("created_at"))
            if not isinstance(timestamp, datetime):
                continue
            if timestamp < cutoff:
                expired_job_ids.append(job_id)
        for job_id in expired_job_ids:
            _jobs.pop(job_id, None)


async def _set_job_state(job_id: str, **updates: Any) -> None:
    async with _jobs_lock:
        if job_id not in _jobs:
            return
        _jobs[job_id].update(updates)
        _jobs[job_id]["updated_at"] = datetime.now(timezone.utc)


def _runtime_unavailable_error(
    engine: BaseTranscriptionEngine,
) -> TranscriptionError:
    return TranscriptionError(
        (
            f"Configured transcription engine '{engine.name}' is unavailable. "
            "Install the local ASR dependencies or configure a transcription "
            "worker, restart LumoraLingo, and retry."
        ),
        engine=engine.name,
        code=TRANSCRIPTION_RUNTIME_UNAVAILABLE_CODE,
    )


async def _run_job(
    job_id: str,
    audio_input: AudioInput,
    remote_url: str | None = None,
    reservation: JobReservation | None = None,
    persist_playback_repair: bool = False,
) -> None:
    try:
        if reservation is not None:
            await reservation.wait_for_start()

        await _set_job_state(job_id, status=_JobStatus.PROCESSING)

        def do_transcription():
            engine = get_default_engine(remote_url=remote_url)

            if not engine.is_available():
                raise _runtime_unavailable_error(engine)

            if not persist_playback_repair:
                return engine.transcribe(audio_input).to_dict()

            source_path = audio_input.to_local_path()
            with prepare_persistent_playback_audio(source_path) as prepared:
                prepared_input = (
                    audio_input
                    if prepared.audio_path == source_path
                    else AudioInput.from_file(
                        prepared.audio_path,
                        requested_language=audio_input.requested_language,
                    )
                )
                payload = engine.transcribe(prepared_input).to_dict()
                repair = prepared.commit()
                if repair is not None:
                    payload["playback_audio_repair"] = repair.to_dict()
                return payload

        result = await run_in_threadpool(do_transcription)
        await _set_job_state(
            job_id, status=_JobStatus.COMPLETED, result=result, error=None
        )
    except Exception as e:
        logger.error("Remote transcription job failed (%s): %s", job_id, e)
        error_code = e.code if isinstance(e, TranscriptionError) else None
        error_message = e.message if isinstance(e, TranscriptionError) else str(e)
        await _set_job_state(
            job_id,
            status=_JobStatus.FAILED,
            result=None,
            error=error_message,
            error_code=error_code,
        )
    finally:
        audio_input.cleanup()
        if reservation is not None:
            await reservation.release()


async def verify_api_key(
    request: Request,
    x_api_key: Annotated[Optional[str], Header()] = None,
    authorization: Annotated[Optional[str], Header()] = None,
) -> str:
    """
    Verify the API key provided in the header.
    """
    allowed_keys = settings.TRANSCRIPTION_SERVICE_API_KEYS

    # If no keys configured, service is disabled (or open if we wanted, but safer to default closed)
    if not allowed_keys or (
        len(allowed_keys) == 1 and allowed_keys[0] == "change-me-to-a-secure-random-key"
    ):
        # Allow the default key only for dev convenience, but warn.
        # Better security: require user to change it.
        pass

    bearer_api_key = None
    if authorization:
        scheme, _, value = authorization.partition(" ")
        if scheme.lower() == "bearer" and value.strip():
            bearer_api_key = value.strip()

    if x_api_key and x_api_key in allowed_keys:
        return x_api_key

    if bearer_api_key and bearer_api_key in allowed_keys:
        return bearer_api_key

    if _is_local_runtime_request(request):
        return LOCAL_RUNTIME_API_KEY_SENTINEL

    if not x_api_key and not bearer_api_key:
        raise HTTPException(status_code=401, detail="Missing API Key")

    raise HTTPException(status_code=403, detail="Invalid API Key")

    return x_api_key


@router.post("", response_model=None)
async def transcribe_audio(
    file: UploadFile | None = File(None),
    audio_url: Annotated[Optional[str], Form()] = None,
    api_key: str = Depends(verify_api_key),
):
    """
    Accept an audio file and return transcription results.

    This endpoint is designed to be called by other instances of this application
    configured with RemoteTranscriptionEngine.
    """
    requested_audio_url = audio_url

    if file and requested_audio_url:
        raise HTTPException(
            status_code=400,
            detail="Provide exactly one input: file or audio_url",
        )
    if not file and not requested_audio_url:
        raise HTTPException(
            status_code=400,
            detail="Missing input. Provide file (multipart) or audio_url",
        )

    source_label = "audio_url"
    if file:
        temp_dir = Path(tempfile.mkdtemp(prefix="remote_transcribe_"))
        safe_name = Path(file.filename or "audio.bin").name
        audio_path = temp_dir / safe_name

        try:
            await _save_upload_file(file.file, audio_path)
            audio_input = AudioInput(_local_path=audio_path, _is_temp=True)
            source_label = safe_name
        except CancelledError:
            _cleanup_temp_dir(temp_dir)
            raise
        except Exception:
            _cleanup_temp_dir(temp_dir)
            raise HTTPException(status_code=500, detail="Failed to save uploaded audio")
    else:
        try:
            source_audio_url = requested_audio_url
            if source_audio_url is None:
                raise ValueError("Missing audio_url")
            audio_input = AudioInput.from_url(source_audio_url)
            source_label = source_audio_url
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))

    reservation = transcription_job_limiter.try_reserve()
    if reservation is None:
        audio_input.cleanup()
        raise HTTPException(
            status_code=429,
            detail="Transcription capacity is full. Try again later.",
        )

    try:
        await reservation.wait_for_start()
        logger.info(
            "Received remote transcription request: %s (Key: %s...)",
            source_label,
            api_key[:4],
        )

        # Run transcription in thread pool (CPU/GPU bound)
        def do_transcription():
            # Force use of local engine (no remote_url)
            # This instance acts as the server
            engine = get_default_engine(remote_url=None)

            # Check availability
            if not engine.is_available():
                error = _runtime_unavailable_error(engine)
                raise HTTPException(status_code=503, detail=error.message)

            result = engine.transcribe(audio_input)
            return result.to_dict()

        result = await run_in_threadpool(do_transcription)
        return result

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Remote transcription failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))

    finally:
        audio_input.cleanup()
        await reservation.release()


@router.post("/jobs", response_model=None)
async def submit_transcription_job(
    file: UploadFile | None = File(None),
    audio_url: Annotated[Optional[str], Form()] = None,
    local_file_path: Annotated[Optional[str], Form()] = None,
    remote_url: Annotated[Optional[str], Form()] = None,
    repair_playback_audio: Annotated[bool, Form()] = False,
    api_key: str = Depends(verify_api_key),
):
    """
    Submit an async transcription job.

    Returns quickly with a job_id. Clients should poll GET /api/transcribe/jobs/{job_id}.
    """
    await _cleanup_expired_jobs()

    requested_audio_url = audio_url
    requested_local_file_path = (local_file_path or "").strip() or None
    requested_remote_url = (remote_url or "").strip() or None
    input_count = (
        int(file is not None)
        + int(bool(requested_audio_url))
        + int(bool(requested_local_file_path))
    )

    if input_count > 1:
        raise HTTPException(
            status_code=400,
            detail="Provide exactly one input: file, audio_url, or local_file_path",
        )
    if input_count == 0:
        raise HTTPException(
            status_code=400,
            detail="Missing input. Provide file (multipart), audio_url, or local_file_path",
        )

    if requested_local_file_path and api_key != LOCAL_RUNTIME_API_KEY_SENTINEL:
        raise HTTPException(
            status_code=400,
            detail="local_file_path is only available to the local runtime",
        )
    if repair_playback_audio and not requested_local_file_path:
        raise HTTPException(
            status_code=400,
            detail="repair_playback_audio requires local_file_path",
        )

    reservation = transcription_job_limiter.try_reserve()
    if reservation is None:
        raise HTTPException(
            status_code=429,
            detail="Transcription capacity is full. Try again later.",
        )

    source_label = "audio_url"
    audio_input: AudioInput | None = None
    try:
        if file:
            temp_dir = Path(tempfile.mkdtemp(prefix="remote_transcribe_job_"))
            safe_name = Path(file.filename or "audio.bin").name
            audio_path = temp_dir / safe_name
            try:
                await _save_upload_file(file.file, audio_path)
                audio_input = AudioInput(_local_path=audio_path, _is_temp=True)
                source_label = safe_name
            except CancelledError:
                _cleanup_temp_dir(temp_dir)
                raise
            except Exception:
                _cleanup_temp_dir(temp_dir)
                raise HTTPException(
                    status_code=500, detail="Failed to save uploaded audio"
                )
        elif requested_local_file_path:
            try:
                audio_input = AudioInput.from_file(requested_local_file_path)
                source_label = requested_local_file_path
            except FileNotFoundError as e:
                raise HTTPException(status_code=400, detail=str(e))
        else:
            try:
                source_audio_url = requested_audio_url
                if source_audio_url is None:
                    raise ValueError("Missing audio_url")
                audio_input = AudioInput.from_url(source_audio_url)
                source_label = source_audio_url
            except ValueError as e:
                raise HTTPException(status_code=400, detail=str(e))
    except BaseException:
        await reservation.release()
        raise

    job_id = uuid4().hex
    now = datetime.now(timezone.utc)
    job_registered = False
    try:
        async with _jobs_lock:
            _jobs[job_id] = {
                "job_id": job_id,
                "status": _JobStatus.PENDING,
                "result": None,
                "error": None,
                "error_code": None,
                "created_at": now,
                "updated_at": now,
            }
            job_registered = True

        logger.info(
            "Accepted async transcription job %s: %s (Key: %s...)",
            job_id,
            source_label,
            api_key[:4],
        )
        asyncio.create_task(
            _run_job(
                job_id,
                audio_input,
                remote_url=requested_remote_url,
                reservation=reservation,
                persist_playback_repair=repair_playback_audio,
            )
        )
    except BaseException as exc:
        if job_registered:
            async with _jobs_lock:
                _jobs.pop(job_id, None)
        audio_input.cleanup()
        await reservation.release()
        if isinstance(exc, CancelledError):
            raise
        raise HTTPException(
            status_code=500,
            detail="Failed to schedule transcription job",
        ) from exc

    return {"job_id": job_id, "status": _JobStatus.PENDING}


@router.get("/jobs/{job_id}", response_model=None)
async def get_transcription_job_status(
    job_id: str,
    api_key: str = Depends(verify_api_key),
):
    """
    Poll an async transcription job status.

    Returns one of: pending, processing, completed, failed.
    """
    del api_key  # Auth is enforced by dependency.
    await _cleanup_expired_jobs()

    async with _jobs_lock:
        payload = _jobs.get(job_id)

    if not payload:
        raise HTTPException(status_code=404, detail="Job not found")

    response = {
        "job_id": payload["job_id"],
        "status": payload["status"],
    }

    if payload["status"] == _JobStatus.COMPLETED:
        response["result"] = payload["result"]
    elif payload["status"] == _JobStatus.FAILED:
        response["error"] = payload["error"] or "Transcription failed"
        if payload.get("error_code"):
            response["error_code"] = payload["error_code"]

    return response
