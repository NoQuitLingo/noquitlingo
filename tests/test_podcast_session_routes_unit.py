from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.api.routers.content_interfaces import podcast_session_routes as router
from app.models.content.podcast_schemas import (
    NativeListeningCatchupRequest,
    PodcastCompletionSyncRequest,
    PodcastProgressRepairRequest,
    PositionSyncRequest,
)


@pytest.mark.asyncio
async def test_position_sync_and_resolution(monkeypatch):
    async def fake_get_episode_position_state(db, user_id, episode_id):
        return SimpleNamespace(
            exists=True,
            position_seconds=7.5,
            duration_seconds=100.0,
            progress_percent=7.5,
            is_finished=False,
            last_synced_at=datetime(2025, 1, 1, tzinfo=UTC),
            server_timestamp=1735689600000,
            progress_version=3,
        )

    monkeypatch.setattr(
        router.podcast_service, "get_position_state", fake_get_episode_position_state
    )
    position = await router.get_episode_position(9, user_id="u1", db=object())
    assert position.exists is True
    assert position.position_seconds == 7.5
    assert position.duration_seconds == 100.0
    assert position.progress_version == 3

    req = PositionSyncRequest(
        position_seconds=10.0,
        is_finished=False,
        duration=60,
        timestamp=1700000000000,
        device_id="dev1",
        device_type="web",
        playback_rate=1.0,
    )

    async def fake_update_episode_state(*args, **kwargs):
        return None

    async def fake_get_episode_state(*args, **kwargs):
        return SimpleNamespace(
            last_synced_at=datetime(2025, 1, 1, tzinfo=UTC),
            position_seconds=8.0,
            progress_percent=8.0,
            is_finished=True,
        )

    monkeypatch.setattr(
        router.podcast_service, "update_episode_state", fake_update_episode_state
    )
    monkeypatch.setattr(
        router.podcast_service, "get_episode_state", fake_get_episode_state
    )
    conflict = await router.sync_position(1, req, user_id="u1", db=object())
    assert conflict.conflict_resolved is True
    assert conflict.position_seconds == 8.0

    async def fake_updated(*args, **kwargs):
        return SimpleNamespace(
            id=1,
            position_seconds=8.0,
            progress_percent=8.0,
            is_finished=True,
        )

    monkeypatch.setattr(router.podcast_service, "update_episode_state", fake_updated)
    synced = await router.sync_position(1, req, user_id="u1", db=object())
    assert synced.conflict_resolved is False
    assert synced.position_seconds == 8.0
    assert synced.is_finished is True

    async def no_state(*args, **kwargs):
        return None

    monkeypatch.setattr(router.podcast_service, "get_episode_state", no_state)
    resolved_none = await router.resolve_position(1, req, user_id="u1", db=object())
    assert resolved_none.message == "No server state found"

    async def old_server(*args, **kwargs):
        return SimpleNamespace(
            last_synced_at=datetime.fromtimestamp((req.timestamp - 1000) / 1000),
            position_seconds=3.0,
            progress_percent=3.0,
            is_finished=False,
        )

    monkeypatch.setattr(router.podcast_service, "get_episode_state", old_server)
    server_authoritative = await router.resolve_position(
        1, req, user_id="u1", db=object()
    )
    assert server_authoritative.message == "Server is authoritative"
    assert server_authoritative.position_seconds == 3.0

    async def server_newer(*args, **kwargs):
        return SimpleNamespace(
            last_synced_at=datetime.fromtimestamp((req.timestamp + 1000) / 1000),
            position_seconds=99.0,
            progress_percent=99.0,
            is_finished=True,
        )

    monkeypatch.setattr(router.podcast_service, "get_episode_state", server_newer)
    server_wins = await router.resolve_position(1, req, user_id="u1", db=object())
    assert server_wins.message == "Server is authoritative"
    assert server_wins.position_seconds == 99.0


@pytest.mark.asyncio
async def test_list_devices(monkeypatch):
    async def fake_list_devices(db, user_id):
        return [{"device_id": "d1", "device_type": "web", "last_active": None}]

    monkeypatch.setattr(router.podcast_service, "list_devices", fake_list_devices)
    resp = await router.list_devices(user_id="u1", db=object())
    assert len(resp.devices) == 1
    assert resp.devices[0].device_id == "d1"


@pytest.mark.asyncio
async def test_typed_position_sync_endpoints(monkeypatch):
    captured_completion = {}
    captured_repair = {}

    state = SimpleNamespace(
        exists=True,
        position_seconds=99.0,
        duration_seconds=100.0,
        progress_percent=99.0,
        is_finished=True,
        last_synced_at=datetime(2025, 1, 1, tzinfo=UTC),
        server_timestamp=1735689600000,
        progress_version=4,
    )

    async def fake_completion(db, **kwargs):
        captured_completion.update(kwargs)
        return SimpleNamespace(
            success=True,
            outcome="applied",
            applied=True,
            equivalent=False,
            conflict=False,
            state=state,
            message=None,
        )

    async def fake_repair(db, **kwargs):
        captured_repair.update(kwargs)
        return SimpleNamespace(
            success=True,
            outcome="conflict",
            applied=False,
            equivalent=False,
            conflict=True,
            state=state,
            message="Server progress changed after preflight",
        )

    monkeypatch.setattr(
        router.podcast_service, "sync_completion_position", fake_completion
    )
    monkeypatch.setattr(
        router.podcast_service,
        "repair_progress_if_unchanged",
        fake_repair,
    )

    completion = await router.sync_completion_position(
        9,
        PodcastCompletionSyncRequest(
            sync_kind="completion",
            is_finished=True,
            position_seconds=99,
            duration_seconds=100,
            timestamp=1700000000000,
            device_id="android",
            device_type="mobile",
            playback_rate=1.25,
        ),
        user_id="u1",
        db=object(),
    )
    assert completion.applied is True
    assert completion.state.is_finished is True
    assert captured_completion["duration_seconds"] == 100
    assert captured_completion["device_id"] == "android"

    repair = await router.repair_position(
        9,
        PodcastProgressRepairRequest(
            sync_kind="progress_repair",
            position_seconds=10,
            duration_seconds=100,
            device_id="android",
            device_type="mobile",
            playback_rate=1.0,
            progress_update_policy="repair_if_unchanged",
            expected={
                "exists": True,
                "progress_version": 3,
                "position_seconds": 5,
                "is_finished": False,
            },
        ),
        user_id="u1",
        db=object(),
    )
    assert repair.conflict is True
    assert repair.state.progress_version == 4
    assert captured_repair["expected"] == {
        "exists": True,
        "progress_version": 3,
        "position_seconds": 5.0,
        "is_finished": False,
    }


@pytest.mark.asyncio
async def test_native_listening_catchup_route(monkeypatch):
    captured = {}

    async def fake_catchup(db, **kwargs):
        captured.update(kwargs)
        return {
            "accepted": True,
            "applied_delta_seconds": 40,
            "equivalent": False,
        }

    monkeypatch.setattr(
        router.podcast_service,
        "record_native_listening_catchup",
        fake_catchup,
    )

    result = await router.record_native_listening_catchup(
        9,
        NativeListeningCatchupRequest(
            sync_kind="native_listening_catchup",
            idempotency_key="scope:run-1:progress:12",
            from_position_seconds=20,
            to_position_seconds=70,
            occurred_at=1780653600000,
            playback_rate=1.25,
            listening_mode="normal",
            timezone="America/Los_Angeles",
        ),
        user_id="u1",
        db=object(),
    )

    assert result.accepted is True
    assert result.applied_delta_seconds == 40
    assert captured == {
        "user_id": "u1",
        "episode_id": 9,
        "idempotency_key": "scope:run-1:progress:12",
        "from_position_seconds": 20.0,
        "to_position_seconds": 70.0,
        "occurred_at": datetime.fromtimestamp(1780653600000 / 1000, tz=UTC),
        "playback_rate": 1.25,
        "listening_mode": "normal",
        "timezone_name": "America/Los_Angeles",
    }


def test_native_listening_catchup_request_rejects_non_finite_timestamp():
    with pytest.raises(ValidationError):
        NativeListeningCatchupRequest(
            idempotency_key="bad-time",
            from_position_seconds=0,
            to_position_seconds=10,
            occurred_at=float("inf"),
        )


@pytest.mark.asyncio
async def test_native_listening_catchup_route_rejects_impossible_timestamp():
    with pytest.raises(HTTPException) as exc_info:
        await router.record_native_listening_catchup(
            9,
            NativeListeningCatchupRequest.model_construct(
                sync_kind="native_listening_catchup",
                idempotency_key="bad-time",
                from_position_seconds=0,
                to_position_seconds=10,
                occurred_at=10**30,
                playback_rate=1,
                listening_mode="normal",
            ),
            user_id="u1",
            db=object(),
        )

    assert exc_info.value.status_code == 400
