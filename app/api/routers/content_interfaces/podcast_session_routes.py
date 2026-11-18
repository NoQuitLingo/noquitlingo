import math
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id, get_optional_current_user_id
from app.core.db import get_db
from app.models.content.podcast_schemas import (
    DeviceInfo,
    DeviceListResponse,
    PodcastCurrentListItemResponse,
    PodcastCurrentListResponse,
    PodcastPlaybackContextUpdateRequest,
    PodcastPlaybackContextResponse,
    ListeningSessionRequest,
    ListeningSessionStartV2Response,
    ListeningSnapshotIngestV2Request,
    ListeningSnapshotIngestV2Response,
    NativeListeningCatchupRequest,
    NativeListeningCatchupResponse,
    PodcastCompletionSyncRequest,
    PositionSyncRequest,
    PositionSyncResponse,
    PodcastPositionState,
    PodcastPositionSyncResponse,
    PodcastProgressRepairRequest,
)
from app.services.content.podcast.podcast_playback_context_service import (
    podcast_playback_context_service,
)
from app.services.content.podcast.podcast_service import podcast_service
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

from app.models.content.podcast_local_activity_schemas import (
    PodcastLocalActivityRequest,
    PodcastLocalActivityResponse,
)
from app.services.content.podcast.podcast_local_activity_service import (
    record_local_listening,
)

router = APIRouter()
NATIVE_CATCHUP_MIN_OCCURRED_AT_MS = 946684800000  # 2000-01-01T00:00:00Z
NATIVE_CATCHUP_MAX_CLOCK_SKEW = timedelta(days=1)


def _json_payload(value: Any) -> Any:
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json")
    return value


def _position_seconds(state) -> float:
    return float(getattr(state, "position_seconds", 0.0) or 0.0)


def _progress_percent(state) -> float | None:
    explicit = getattr(state, "progress_percent", None)
    if explicit is not None:
        return float(explicit)
    duration = float(getattr(state, "duration_seconds", 0.0) or 0.0)
    if duration <= 0:
        return None
    return round(max(0.0, min(100.0, (_position_seconds(state) / duration) * 100)), 1)


def _server_timestamp_ms(state) -> float:
    last_synced_at = getattr(state, "last_synced_at", None)
    return last_synced_at.timestamp() * 1000 if last_synced_at else time.time() * 1000


def _position_response(
    *,
    state,
    conflict_resolved: bool,
    message: str | None = None,
) -> PositionSyncResponse:
    position = _position_seconds(state)
    return PositionSyncResponse(
        success=True,
        position_seconds=position,
        is_finished=bool(getattr(state, "is_finished", False)),
        server_timestamp=_server_timestamp_ms(state),
        conflict_resolved=conflict_resolved,
        message=message,
        progress_percent=_progress_percent(state),
    )


@router.post("/session/local-activity", response_model=PodcastLocalActivityResponse)
async def post_local_listening_activity(
    request: PodcastLocalActivityRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await record_local_listening(db, user_id, request)


@router.post("/session/start-v2", response_model=ListeningSessionStartV2Response)
async def start_session_v2(
    req: ListeningSessionRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        session, session_token = await podcast_service.start_listening_session_v2(
            db,
            user_id,
            req.episode_id,
            listening_mode=req.listening_mode,
            playback_mode=req.playback_mode,
            playlist_id=req.playlist_id,
            source_type=req.source_type,
            source_id=req.source_id,
            order_mode=req.order_mode,
            source_order=req.source_order,
            timezone_name=req.timezone,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="podcast",
        entity_type="listening_session",
        entity_id=str(session.id),
        operation="start",
        payload={
            "local_session_id": session.id,
            "episode_id": req.episode_id,
            "listening_mode": req.listening_mode,
            "playback_mode": req.playback_mode,
            "playlist_id": req.playlist_id,
            "source_type": req.source_type,
            "source_id": req.source_id,
            "order_mode": req.order_mode,
            "source_order": req.source_order,
            "timezone": req.timezone,
            "started_at": session.started_at.isoformat(),
            "tracking_version": 2,
        },
    )
    return {
        "session_id": session.id,
        "session_token": session_token,
        "tracking_version": 2,
        "started_at": session.started_at.isoformat(),
    }


@router.post("/current-list/context", response_model=PodcastPlaybackContextResponse)
async def update_current_list_context(
    req: PodcastPlaybackContextUpdateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        response = await podcast_playback_context_service.record_source_playback(
            db,
            user_id=user_id,
            source_type=req.source_type,
            source_id=req.source_id,
            episode_id=req.episode_id,
            order_mode=req.order_mode,
            source_order=req.source_order,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="current_position_state",
        domain="podcast",
        entity_type="playback_context",
        entity_id=req.source_id or req.source_type,
        operation="update",
        payload={
            **req.model_dump(mode="json"),
            "response": _json_payload(response),
        },
    )
    return response


@router.get("/current-list", response_model=PodcastCurrentListResponse)
async def get_current_list(
    limit: int = 20,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    result = await podcast_playback_context_service.get_current_list_preview(
        db,
        user_id=user_id,
        limit=limit,
    )
    if result is None:
        raise HTTPException(status_code=404, detail="Current podcast list not found")
    return result


def _position_state_response(state) -> PodcastPositionState:
    return PodcastPositionState(
        exists=bool(getattr(state, "exists", False)),
        position_seconds=float(getattr(state, "position_seconds", 0.0) or 0.0),
        duration_seconds=float(getattr(state, "duration_seconds", 0.0) or 0.0),
        is_finished=bool(getattr(state, "is_finished", False)),
        last_synced_at=getattr(state, "last_synced_at", None),
        server_timestamp=float(getattr(state, "server_timestamp", time.time() * 1000)),
        progress_version=getattr(state, "progress_version", None),
        progress_percent=getattr(state, "progress_percent", None),
    )


def _typed_sync_response(result) -> PodcastPositionSyncResponse:
    return PodcastPositionSyncResponse(
        success=bool(getattr(result, "success", True)),
        outcome=getattr(result, "outcome", "ignored"),
        applied=bool(getattr(result, "applied", False)),
        equivalent=bool(getattr(result, "equivalent", False)),
        conflict=bool(getattr(result, "conflict", False)),
        state=_position_state_response(getattr(result, "state", None)),
        message=getattr(result, "message", None),
        progress_percent=getattr(
            getattr(result, "state", None), "progress_percent", None
        ),
    )


@router.get("/current-list/next", response_model=PodcastCurrentListItemResponse | None)
async def get_current_list_next_episode(
    finished_episode_id: int | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await podcast_playback_context_service.resolve_next_item(
        db,
        user_id=user_id,
        finished_episode_id=finished_episode_id,
    )


@router.post("/session/ingest-v2", response_model=ListeningSnapshotIngestV2Response)
async def ingest_session_v2(
    req: ListeningSnapshotIngestV2Request,
    user_id: str | None = Depends(get_optional_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await podcast_service.ingest_listening_snapshot_v2(
            db,
            session_id=req.session_id,
            session_token=req.session_token,
            seq=req.seq,
            client_ts_ms=req.client_ts_ms,
            position_seconds=req.position_seconds,
            duration_seconds=req.duration_seconds,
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
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id or "session-token",
        mutation_class="append_only_event",
        domain="podcast",
        entity_type="listening_session_snapshot",
        entity_id=str(req.session_id),
        operation="ingest",
        payload={
            "local_session_id": req.session_id,
            "seq": req.seq,
            "client_ts_ms": req.client_ts_ms,
            "position_seconds": req.position_seconds,
            "duration_seconds": req.duration_seconds,
            "playback_rate": req.playback_rate,
            "is_playing": req.is_playing,
            "is_interacting": req.is_interacting,
            "reason": req.reason,
            "is_finished": req.is_finished,
            "result": result,
        },
    )
    return result


@router.post("/session/end-v2", response_model=ListeningSnapshotIngestV2Response)
async def end_session_v2(
    req: ListeningSnapshotIngestV2Request,
    user_id: str | None = Depends(get_optional_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await podcast_service.end_listening_session_v2(
            db,
            session_id=req.session_id,
            session_token=req.session_token,
            seq=req.seq,
            client_ts_ms=req.client_ts_ms,
            position_seconds=req.position_seconds,
            duration_seconds=req.duration_seconds,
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
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id or "session-token",
        mutation_class="append_only_event",
        domain="podcast",
        entity_type="listening_session_snapshot",
        entity_id=str(req.session_id),
        operation="end",
        payload={
            "local_session_id": req.session_id,
            "seq": req.seq,
            "client_ts_ms": req.client_ts_ms,
            "position_seconds": req.position_seconds,
            "duration_seconds": req.duration_seconds,
            "playback_rate": req.playback_rate,
            "is_playing": req.is_playing,
            "is_interacting": req.is_interacting,
            "reason": req.reason,
            "is_finished": req.is_finished,
            "result": result,
        },
    )
    return result


@router.get("/episode/{episode_id}/position", response_model=PodcastPositionState)
async def get_episode_position(
    episode_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    state = await podcast_service.get_position_state(db, user_id, episode_id)
    return _position_state_response(state)


@router.post(
    "/episode/{episode_id}/position/completion-sync",
    response_model=PodcastPositionSyncResponse,
)
async def sync_completion_position(
    episode_id: int,
    request: PodcastCompletionSyncRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    timestamp = datetime.fromtimestamp(request.timestamp / 1000, tz=timezone.utc)
    result = await podcast_service.sync_completion_position(
        db,
        user_id=user_id,
        episode_id=episode_id,
        position_seconds=request.position_seconds,
        duration_seconds=request.duration_seconds,
        timestamp=timestamp,
        device_id=request.device_id,
        device_type=request.device_type,
        playback_rate=request.playback_rate,
    )
    response = _typed_sync_response(result)
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="current_position_state",
        domain="podcast",
        entity_type="episode_position",
        entity_id=str(episode_id),
        operation="completion_sync",
        payload={
            "episode_id": episode_id,
            **request.model_dump(mode="json"),
            "response": response.model_dump(mode="json"),
        },
    )
    return response


@router.post(
    "/episode/{episode_id}/position/progress-repair",
    response_model=PodcastPositionSyncResponse,
)
async def repair_position(
    episode_id: int,
    request: PodcastProgressRepairRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    result = await podcast_service.repair_progress_if_unchanged(
        db,
        user_id=user_id,
        episode_id=episode_id,
        position_seconds=request.position_seconds,
        duration_seconds=request.duration_seconds,
        device_id=request.device_id,
        device_type=request.device_type,
        playback_rate=request.playback_rate,
        expected=request.expected.model_dump(),
    )
    response = _typed_sync_response(result)
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="current_position_state",
        domain="podcast",
        entity_type="episode_position",
        entity_id=str(episode_id),
        operation="progress_repair",
        payload={
            "episode_id": episode_id,
            **request.model_dump(mode="json"),
            "response": response.model_dump(mode="json"),
        },
    )
    return response


@router.post(
    "/episode/{episode_id}/listening/native-catchup",
    response_model=NativeListeningCatchupResponse,
)
async def record_native_listening_catchup(
    episode_id: int,
    request: NativeListeningCatchupRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        now_utc = datetime.now(timezone.utc)
        max_occurred_at_ms = int(
            (now_utc + NATIVE_CATCHUP_MAX_CLOCK_SKEW).timestamp() * 1000
        )
        if (
            not math.isfinite(float(request.occurred_at))
            or request.occurred_at < NATIVE_CATCHUP_MIN_OCCURRED_AT_MS
            or request.occurred_at > max_occurred_at_ms
        ):
            raise ValueError("occurred_at is outside supported range")

        occurred_at = datetime.fromtimestamp(
            request.occurred_at / 1000,
            tz=timezone.utc,
        )
        result = await podcast_service.record_native_listening_catchup(
            db,
            user_id=user_id,
            episode_id=episode_id,
            idempotency_key=request.idempotency_key,
            from_position_seconds=request.from_position_seconds,
            to_position_seconds=request.to_position_seconds,
            occurred_at=occurred_at,
            playback_rate=request.playback_rate,
            listening_mode=request.listening_mode,
            timezone_name=request.timezone,
        )
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="append_only_event",
            domain="podcast",
            entity_type="native_listening_catchup",
            entity_id=request.idempotency_key,
            operation="record",
            payload={
                "episode_id": episode_id,
                **request.model_dump(mode="json"),
                "result": result,
            },
        )
        return NativeListeningCatchupResponse(**result)
    except (OverflowError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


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
        request.position_seconds,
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
                position_seconds=0.0,
                is_finished=False,
                server_timestamp=time.time() * 1000,
                conflict_resolved=True,
                message="Position not updated (server has newer data)",
            )
        return _position_response(
            state=current_state,
            conflict_resolved=True,
            message="Position not updated (server has newer data)",
        )

    response = _position_response(state=result, conflict_resolved=False).model_copy(
        update={"server_timestamp": time.time() * 1000}
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="current_position_state",
        domain="podcast",
        entity_type="episode_position",
        entity_id=str(episode_id),
        operation="sync",
        payload={
            "episode_id": episode_id,
            "position_seconds": request.position_seconds,
            "duration": request.duration,
            "is_finished": request.is_finished,
            "device_id": request.device_id,
            "device_type": request.device_type,
            "playback_rate": request.playback_rate,
            "response": response.model_dump(mode="json"),
        },
    )
    return response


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
            position_seconds=request.position_seconds,
            server_timestamp=time.time() * 1000,
            conflict_resolved=False,
            message="No server state found",
        )

    return _position_response(
        state=current_state,
        conflict_resolved=True,
        message="Server is authoritative",
    )
