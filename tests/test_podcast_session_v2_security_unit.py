from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_session_routes as router
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.content.podcast_schemas import ListeningSnapshotIngestV2Request
from app.services.content.podcast.podcast_service import podcast_service


async def _create_episode(db_session, suffix: str) -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url=f"https://security.example.com/{suffix}.xml",
        title=f"Security Feed {suffix}",
    )
    episode = PodcastEpisode(
        feed=feed,
        guid=f"security-guid-{suffix}",
        title=f"Security Episode {suffix}",
        audio_url=f"https://security.example.com/{suffix}.mp3",
        transcript_status="none",
    )
    db_session.add(feed)
    db_session.add(episode)
    await db_session.commit()
    await db_session.refresh(episode)
    return episode


def _v2_req(**overrides) -> ListeningSnapshotIngestV2Request:
    payload = {
        "session_id": 1,
        "session_token": "token",
        "seq": 2,
        "client_ts_ms": 1_700_000_000_000,
        "position_seconds": 12.5,
        "playback_rate": 1.0,
        "is_playing": True,
        "reason": "heartbeat",
        "is_finished": False,
    }
    payload.update(overrides)
    return ListeningSnapshotIngestV2Request(**payload)


@pytest.mark.asyncio
async def test_v2_ingest_route_rejects_invalid_token(monkeypatch):
    async def fake_ingest(_db, **_kwargs):
        raise PermissionError("Invalid session token")

    monkeypatch.setattr(
        router.podcast_service,
        "ingest_listening_snapshot_v2",
        fake_ingest,
    )

    with pytest.raises(HTTPException) as exc:
        await router.ingest_session_v2(_v2_req(), user=None, db=object())
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_v2_ingest_route_rejects_foreign_session(monkeypatch):
    async def fake_ingest(_db, **_kwargs):
        return None

    monkeypatch.setattr(
        router.podcast_service,
        "ingest_listening_snapshot_v2",
        fake_ingest,
    )

    with pytest.raises(HTTPException) as exc:
        await router.ingest_session_v2(
            _v2_req(),
            user=SimpleNamespace(id=99),
            db=object(),
        )
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_v2_ingest_requires_token_for_hidden_reason(db_session):
    episode = await _create_episode(db_session, "missing-token")
    session, _token = await podcast_service.start_listening_session_v2(
        db_session,
        user_id="u1",
        episode_id=episode.id,
    )

    with pytest.raises(PermissionError):
        await podcast_service.ingest_listening_snapshot_v2(
            db_session,
            session_id=session.id,
            session_token=None,
            seq=1,
            client_ts_ms=1_700_000_000_000,
            position_seconds=2,
            playback_rate=1.0,
            is_playing=True,
            reason="hidden",
            user_id=None,
        )
