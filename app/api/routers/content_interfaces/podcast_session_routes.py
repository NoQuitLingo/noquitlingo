import time
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user, get_current_user_id
from app.core.db import get_db
from app.models.orm import User
from app.models.content.podcast_schemas import (
    DeviceInfo,
    DeviceListResponse,
    ListeningSessionRequest,
    ListeningSessionStartV2Response,
    ListeningSnapshotIngestV2Request,
    ListeningSnapshotIngestV2Response,
    ListeningSessionUpdateRequest,
    PositionSyncRequest,
    PositionSyncResponse,
)
from app.services.content.podcast_service import podcast_service

router = APIRouter()


def _resume_position(state) -> float:
    return float(
        getattr(
            state,
            "resume_position_seconds",
            getattr(state, "current_position_seconds", 0.0),
        )
        or 0.0
    )


def _furthest_position(state) -> float:
    return float(
        getattr(state, "furthest_position_seconds", _resume_position(state)) or 0.0
    )


def _progress_percent(state) -> int | None:
    explicit = getattr(state, "progress_percent", None)
    if explicit is not None:
        return int(explicit)
    duration = float(getattr(state, "duration_seconds", 0.0) or 0.0)
    if duration <= 0:
        return None
    return int(max(0, min(100, round((_furthest_position(state) / duration) * 100))))


def _server_timestamp_ms(state) -> float:
    last_synced_at = getattr(state, "last_synced_at", None)
    return last_synced_at.timestamp() * 1000 if last_synced_at else time.time() * 1000


def _position_response(
    *,
    state,
    conflict_resolved: bool,
    message: str | None = None,
) -> PositionSyncResponse:
    resume_position = _resume_position(state)
    return PositionSyncResponse(
        success=True,
        position=resume_position,
        is_finished=bool(getattr(state, "is_finished", False)),
        server_timestamp=_server_timestamp_ms(state),
        conflict_resolved=conflict_resolved,
        message=message,
        resume_position_seconds=resume_position,
        furthest_position_seconds=_furthest_position(state),
        progress_percent=_progress_percent(state),
    )


@router.post("/session/start-v2", response_model=ListeningSessionStartV2Response)
async def start_session_v2(
    req: ListeningSessionRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    session, session_token = await podcast_service.start_listening_session_v2(
        db,
        user_id,
        req.episode_id,
        listening_mode=req.listening_mode,
    )
    return {
        "session_id": session.id,
        "session_token": session_token,
        "tracking_version": 2,
        "started_at": session.started_at.isoformat(),
    }


@router.post("/session/ingest-v2", response_model=ListeningSnapshotIngestV2Response)
async def ingest_session_v2(
    req: ListeningSnapshotIngestV2Request,
    user: User | None = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    user_id = str(user.id) if user else None
    try:
        result = await podcast_service.ingest_listening_snapshot_v2(
            db,
            session_id=req.session_id,
            session_token=req.session_token,
            seq=req.seq,
            client_ts_ms=req.client_ts_ms,
            position_seconds=req.position_seconds,
            playback_rate=req.playback_rate,
            is_playing=req.is_playing,
            is_interacting=req.is_interacting,
            reason=req.reason,
            is_finished=req.is_finished,
            user_id=user_id,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc

    if not result:
        raise HTTPException(status_code=404, detail="Session not found")
    return result


@router.post("/session/end-v2", response_model=ListeningSnapshotIngestV2Response)
async def end_session_v2(
    req: ListeningSnapshotIngestV2Request,
    user: User | None = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    user_id = str(user.id) if user else None
    try:
        result = await podcast_service.end_listening_session_v2(
            db,
            session_id=req.session_id,
            session_token=req.session_token,
            seq=req.seq,
            client_ts_ms=req.client_ts_ms,
            position_seconds=req.position_seconds,
            playback_rate=req.playback_rate,
            is_playing=req.is_playing,
            is_interacting=req.is_interacting,
            reason=req.reason,
            is_finished=req.is_finished,
            user_id=user_id,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc

    if not result:
        raise HTTPException(status_code=404, detail="Session not found")
    return result


@router.post("/session/start")
async def start_session(
    req: ListeningSessionRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    session = await podcast_service.start_listening_session(
        db,
        user_id,
        req.episode_id,
        listening_mode=req.listening_mode,
    )
    return {
        "session_id": session.id,
        "started_at": session.started_at.isoformat(),
    }


@router.post("/session/update")
async def update_session(
    req: ListeningSessionUpdateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id
    session = await podcast_service.update_listening_session(
        db,
        req.session_id,
        req.total_active_seconds,
        req.last_position_seconds,
        req.is_finished,
    )
    if not session:
        from fastapi import HTTPException

        raise HTTPException(status_code=404, detail="Session not found")
    return {"success": True}


@router.post("/session/update-beacon")
async def update_session_beacon(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    import json

    try:
        body = await request.body()
        data = json.loads(body.decode("utf-8"))

        session_id = data.get("session_id")
        active_seconds = data.get("active_seconds", 0)
        position_seconds = data.get("position_seconds", 0)

        if not session_id:
            return {"success": False, "error": "Missing session_id"}

        is_finished = data.get("is_finished", False)
        session = await podcast_service.update_listening_session(
            db,
            session_id,
            active_seconds,
            position_seconds,
            is_finished=is_finished,
        )
        return {"success": session is not None}
    except Exception as exc:  # pragma: no cover - defensive branch
        return {"success": False, "error": str(exc)}


@router.post("/session/end")
async def end_session(
    req: ListeningSessionUpdateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id
    session = await podcast_service.end_listening_session(
        db,
        req.session_id,
        req.total_active_seconds,
        req.last_position_seconds,
        req.is_finished,
    )
    if not session:
        from fastapi import HTTPException

        raise HTTPException(status_code=404, detail="Session not found")
    return {"success": True}


@router.get("/episode/{episode_id}/position")
async def get_episode_position(
    episode_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    state = await podcast_service.get_episode_state(db, user_id, episode_id)
    if state is None:
        return {
            "position_seconds": 0.0,
            "resume_position_seconds": 0.0,
            "furthest_position_seconds": 0.0,
            "progress_percent": None,
            "is_finished": False,
        }
    resume_position = _resume_position(state)
    return {
        "position_seconds": resume_position,
        "resume_position_seconds": resume_position,
        "furthest_position_seconds": _furthest_position(state),
        "progress_percent": _progress_percent(state),
        "is_finished": bool(getattr(state, "is_finished", False)),
    }


@router.post("/episode/{episode_id}/position/sync")
async def sync_position(
    episode_id: int,
    request: PositionSyncRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    timestamp = datetime.fromtimestamp(request.timestamp / 1000, tz=timezone.utc)
    result = await podcast_service.update_episode_state(
        db,
        user_id,
        episode_id,
        request.position,
        is_finished=request.is_finished,
        duration=request.duration,
        device_id=request.device_id,
        device_type=request.device_type,
        timestamp=timestamp,
        playback_rate=request.playback_rate,
    )

    if result is None:
        current_state = await podcast_service.get_episode_state(db, user_id, episode_id)
        if current_state is None:
            return PositionSyncResponse(
                success=True,
                position=0.0,
                is_finished=False,
                server_timestamp=time.time() * 1000,
                conflict_resolved=True,
                message="Position not updated (server has newer data)",
                resume_position_seconds=0.0,
                furthest_position_seconds=0.0,
            )
        return _position_response(
            state=current_state,
            conflict_resolved=True,
            message="Position not updated (server has newer data)",
        )

    response = _position_response(state=result, conflict_resolved=False)
    return response.model_copy(update={"server_timestamp": time.time() * 1000})


@router.get("/devices")
async def list_devices(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    devices = await podcast_service.list_devices(db, user_id)
    return DeviceListResponse(devices=[DeviceInfo(**item) for item in devices])


@router.post("/episode/{episode_id}/position/resolve")
async def resolve_position(
    episode_id: int,
    request: PositionSyncRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    current_state = await podcast_service.get_episode_state(db, user_id, episode_id)
    if not current_state:
        return PositionSyncResponse(
            success=True,
            position=request.position,
            server_timestamp=time.time() * 1000,
            conflict_resolved=False,
            message="No server state found",
        )

    return _position_response(
        state=current_state,
        conflict_resolved=True,
        message="Server is authoritative",
    )
