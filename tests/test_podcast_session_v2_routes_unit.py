from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_session_routes as router
from app.models.content.podcast_schemas import (
    ListeningSessionRequest,
    ListeningSnapshotIngestV2Request,
)


@pytest.mark.asyncio
async def test_v2_start_ingest_end_routes(monkeypatch):
    captured_start = {}

    async def fake_start(
        db,
        user_id,
        episode_id,
        listening_mode,
        playback_mode="single",
        playlist_id=None,
        **kwargs,
    ):
        captured_start.update(kwargs)
        return (
            SimpleNamespace(id=33, started_at=datetime(2026, 3, 27, tzinfo=UTC)),
            "token-33",
        )

    async def fake_ingest(db, **kwargs):
        if kwargs["session_id"] == 404:
            return None
        return {
            "accepted": True,
            "applied_delta_seconds": 5,
            "server_total_active_seconds": 12,
            "last_seq": kwargs["seq"],
        }

    async def fake_end(db, **kwargs):
        if kwargs["session_id"] == 404:
            return None
        return {
            "accepted": True,
            "applied_delta_seconds": 3,
            "server_total_active_seconds": 15,
            "last_seq": kwargs["seq"],
        }

    monkeypatch.setattr(
        router.podcast_service, "start_listening_session_v2", fake_start
    )
    monkeypatch.setattr(
        router.podcast_service,
        "ingest_listening_snapshot_v2",
        fake_ingest,
    )
    monkeypatch.setattr(router.podcast_service, "end_listening_session_v2", fake_end)

    started = await router.start_session_v2(
        ListeningSessionRequest(
            episode_id=1,
            listening_mode="normal",
            timezone="Asia/Shanghai",
        ),
        user_id="u1",
        db=object(),
    )
    assert started["session_id"] == 33
    assert started["session_token"] == "token-33"
    assert started["tracking_version"] == 2
    assert captured_start["timezone_name"] == "Asia/Shanghai"

    req = ListeningSnapshotIngestV2Request(
        session_id=1,
        session_token="token-33",
        seq=2,
        client_ts_ms=1700000000000,
        position_seconds=42.5,
        playback_rate=1.0,
        is_playing=True,
        reason="heartbeat",
    )

    ingested = await router.ingest_session_v2(req, user_id=None, db=object())
    assert ingested["accepted"] is True
    assert ingested["last_seq"] == 2

    ended = await router.end_session_v2(req, user_id=None, db=object())
    assert ended["accepted"] is True
    assert ended["server_total_active_seconds"] == 15

    with pytest.raises(HTTPException) as ingest_missing:
        await router.ingest_session_v2(
            req.model_copy(update={"session_id": 404}),
            user_id=None,
            db=object(),
        )
    assert ingest_missing.value.status_code == 404

    with pytest.raises(HTTPException) as end_missing:
        await router.end_session_v2(
            req.model_copy(update={"session_id": 404}),
            user_id=None,
            db=object(),
        )
    assert end_missing.value.status_code == 404
