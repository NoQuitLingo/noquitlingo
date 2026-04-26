from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_session_routes as router
from app.models.content.podcast_schemas import (
    ListeningSessionRequest,
    ListeningSessionUpdateRequest,
    PositionSyncRequest,
)


class _FakeRequest:
    def __init__(self, payload: bytes):
        self._payload = payload

    async def body(self):
        return self._payload


@pytest.mark.asyncio
async def test_start_update_end_session_paths(monkeypatch):
    async def fake_start(db, user_id, episode_id, listening_mode):
        return SimpleNamespace(id=5, started_at=datetime(2025, 1, 1, tzinfo=UTC))

    async def fake_update(
        db, session_id, total_active_seconds, last_position_seconds, is_finished
    ):
        return None if session_id == 404 else SimpleNamespace(id=session_id)

    async def fake_end(
        db, session_id, total_active_seconds, last_position_seconds, is_finished
    ):
        return None if session_id == 404 else SimpleNamespace(id=session_id)

    monkeypatch.setattr(router.podcast_service, "start_listening_session", fake_start)
    monkeypatch.setattr(router.podcast_service, "update_listening_session", fake_update)
    monkeypatch.setattr(router.podcast_service, "end_listening_session", fake_end)

    started = await router.start_session(
        ListeningSessionRequest(episode_id=1, listening_mode="normal"),
        user_id="u1",
        db=object(),
    )
    assert started["session_id"] == 5

    updated = await router.update_session(
        ListeningSessionUpdateRequest(
            session_id=1,
            total_active_seconds=10,
            last_position_seconds=1.2,
            is_finished=False,
        ),
        user_id="u1",
        db=object(),
    )
    assert updated["success"] is True

    with pytest.raises(HTTPException) as exc:
        await router.update_session(
            ListeningSessionUpdateRequest(
                session_id=404,
                total_active_seconds=1,
                last_position_seconds=0,
                is_finished=False,
            ),
            user_id="u1",
            db=object(),
        )
    assert exc.value.status_code == 404

    ended = await router.end_session(
        ListeningSessionUpdateRequest(
            session_id=2,
            total_active_seconds=11,
            last_position_seconds=2.2,
            is_finished=True,
        ),
        user_id="u1",
        db=object(),
    )
    assert ended["success"] is True

    with pytest.raises(HTTPException):
        await router.end_session(
            ListeningSessionUpdateRequest(
                session_id=404,
                total_active_seconds=1,
                last_position_seconds=0,
                is_finished=False,
            ),
            user_id="u1",
            db=object(),
        )


@pytest.mark.asyncio
async def test_update_session_beacon_paths(monkeypatch):
    async def fake_update(
        db, session_id, total_active_seconds, last_position_seconds, is_finished
    ):
        return None if session_id == 0 else SimpleNamespace(id=session_id)

    monkeypatch.setattr(router.podcast_service, "update_listening_session", fake_update)

    missing = await router.update_session_beacon(_FakeRequest(b"{}"), db=object())
    assert missing["success"] is False

    ok_req = _FakeRequest(
        b'{"session_id": 3, "active_seconds": 9, "position_seconds": 4.1, "is_finished": true}'
    )
    ok = await router.update_session_beacon(ok_req, db=object())
    assert ok["success"] is True

    err = await router.update_session_beacon(_FakeRequest(b"not json"), db=object())
    assert err["success"] is False


@pytest.mark.asyncio
async def test_position_sync_and_resolution(monkeypatch):
    async def fake_get_episode_position_state(db, user_id, episode_id):
        return SimpleNamespace(
            resume_position_seconds=7.5,
            furthest_position_seconds=75.0,
            duration_seconds=100.0,
            progress_percent=75,
            is_finished=False,
            last_synced_at=datetime(2025, 1, 1, tzinfo=UTC),
        )

    monkeypatch.setattr(
        router.podcast_service, "get_episode_state", fake_get_episode_position_state
    )
    position = await router.get_episode_position(9, user_id="u1", db=object())
    assert position == {
        "position_seconds": 7.5,
        "resume_position_seconds": 7.5,
        "furthest_position_seconds": 75.0,
        "progress_percent": 75,
        "is_finished": False,
    }

    req = PositionSyncRequest(
        position=10.0,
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
            resume_position_seconds=8.0,
            furthest_position_seconds=80.0,
            progress_percent=80,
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
    assert conflict.position == 8.0

    async def fake_updated(*args, **kwargs):
        return SimpleNamespace(
            id=1,
            resume_position_seconds=8.0,
            furthest_position_seconds=80.0,
            progress_percent=80,
            is_finished=True,
        )

    monkeypatch.setattr(router.podcast_service, "update_episode_state", fake_updated)
    synced = await router.sync_position(1, req, user_id="u1", db=object())
    assert synced.conflict_resolved is False
    assert synced.position == 8.0
    assert synced.is_finished is True

    async def no_state(*args, **kwargs):
        return None

    monkeypatch.setattr(router.podcast_service, "get_episode_state", no_state)
    resolved_none = await router.resolve_position(1, req, user_id="u1", db=object())
    assert resolved_none.message == "No server state found"

    async def old_server(*args, **kwargs):
        return SimpleNamespace(
            last_synced_at=datetime.fromtimestamp((req.timestamp - 1000) / 1000),
            resume_position_seconds=3.0,
            furthest_position_seconds=30.0,
            progress_percent=30,
            is_finished=False,
        )

    monkeypatch.setattr(router.podcast_service, "get_episode_state", old_server)
    server_authoritative = await router.resolve_position(1, req, user_id="u1", db=object())
    assert server_authoritative.message == "Server is authoritative"
    assert server_authoritative.position == 3.0

    async def server_newer(*args, **kwargs):
        return SimpleNamespace(
            last_synced_at=datetime.fromtimestamp((req.timestamp + 1000) / 1000),
            resume_position_seconds=99.0,
            furthest_position_seconds=99.0,
            progress_percent=99,
            is_finished=True,
        )

    monkeypatch.setattr(router.podcast_service, "get_episode_state", server_newer)
    server_wins = await router.resolve_position(1, req, user_id="u1", db=object())
    assert server_wins.message == "Server is authoritative"
    assert server_wins.position == 99.0


@pytest.mark.asyncio
async def test_list_devices(monkeypatch):
    async def fake_list_devices(db, user_id):
        return [{"device_id": "d1", "device_type": "web", "last_active": None}]

    monkeypatch.setattr(router.podcast_service, "list_devices", fake_list_devices)
    resp = await router.list_devices(user_id="u1", db=object())
    assert len(resp.devices) == 1
    assert resp.devices[0].device_id == "d1"
