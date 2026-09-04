from datetime import UTC, datetime
import hashlib

import pytest
from sqlalchemy import select

from app.api.deps.auth import get_current_user_id_with_access_or_refresh
from app.api.routers.learning import podcast_review as podcast_review_router
from app.main import app
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.learning.podcast_review_orm import (
    PodcastReviewClip,
    PodcastReviewClipAsset,
)
from app.services.learning import podcast_review_asset_service as asset_service


async def _episode(db_session) -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url="https://example.com/review-feed.xml",
        title="Review feed",
        description=None,
        author=None,
        image_url=None,
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="podcast-review-router-v1",
        title="Router review episode",
        description=None,
        audio_url="https://example.com/episode.mp3",
        duration_seconds=80,
        transcript_status="completed",
        transcript_segments=[
            {
                "index": index,
                "start_time": index * 4.0,
                "end_time": index * 4.0 + 3.5,
                "text": f"Sentence {index}",
            }
            for index in range(20)
        ],
        published_at=datetime.now(UTC),
    )
    db_session.add(episode)
    await db_session.flush()
    return episode


@pytest.mark.asyncio
async def test_podcast_review_api_first_answer_workflow(
    client, db_session, monkeypatch: pytest.MonkeyPatch
):
    episode = await _episode(db_session)

    evidence = await client.put(
        f"/api/podcast-review/episodes/{episode.id}/evidence",
        json={
            "session_key": "session:router",
            "evidence_key": "manual:router",
            "kind": "manual_clip",
            "observed_at": "2026-08-29T18:00:00.000Z",
            "position_seconds": 36,
        },
    )
    assert evidence.status_code == 200
    assert evidence.json()["observed_at"] == "2026-08-29T18:00:00Z"

    plan = await client.post(
        f"/api/podcast-review/episodes/{episode.id}/plans",
        json={
            "session_key": "session:router",
            "coverage": 1,
            "audio_duration_seconds": 80,
            "observations": [],
        },
    )
    assert plan.status_code == 200
    assert plan.json()["candidate_count"] == 1

    confirmed = await client.post(
        f"/api/podcast-review/plans/{plan.json()['id']}/confirm",
        json={
            "coverage": 1,
            "plan_revision": plan.json()["revision"],
            "idempotency_key": "confirm:router",
            "selected_candidate_keys": [plan.json()["candidates"][0]["candidate_key"]],
        },
    )
    assert confirmed.status_code == 200
    assert confirmed.json()["plan"]["status"] == "confirmed"
    assert confirmed.json()["clips"][0]["status"] == "awaiting_upload"

    # Production uses short independent sessions around media work. Reuse the
    # externally transacted fixture session so this route test sees the same DB.
    class SessionContext:
        async def __aenter__(self):
            return db_session

        async def __aexit__(self, _exc_type, _exc, _traceback):
            return None

    monkeypatch.setattr(asset_service, "AsyncSessionLocal", SessionContext)

    def reject_media(_source_path, _destination_path):
        raise asset_service.PodcastClipAssetError(
            "upload_decode_unsupported", "Uploaded Clip audio could not be decoded"
        )

    monkeypatch.setattr(asset_service, "_prepare_uploaded_m4a", reject_media)
    invalid_audio = b"not-a-real-m4a"
    failed_upload = await client.put(
        f"/api/podcast-review/clips/{confirmed.json()['clips'][0]['id']}/asset",
        files={"audio": ("clip.m4a", invalid_audio, "audio/mp4")},
        data={"source_sha256": hashlib.sha256(invalid_audio).hexdigest()},
    )
    assert failed_upload.status_code == 422

    clip = await db_session.scalar(
        select(PodcastReviewClip).where(PodcastReviewClip.user_id == "default_user")
    )
    assert clip is not None
    assert clip.status == "upload_failed"
    assert clip.upload_error == "upload_decode_unsupported"
    assert clip.upload_attempts == 1
    pending_inventory = await client.get("/api/podcast-review/inventory")
    assert pending_inventory.status_code == 200
    assert pending_inventory.json()["pending_sync_count"] == 0
    assert pending_inventory.json()["upload_failed_count"] == 1
    assert pending_inventory.json()["new_count"] == 0

    asset = PodcastReviewClipAsset(
        owner_user_id="default_user",
        sha256="c" * 64,
        source_sha256="3" * 64,
        relative_path="test/router.m4a",
        mime_type="audio/mp4",
        byte_size=20,
        duration_seconds=12,
    )
    db_session.add(asset)
    await db_session.flush()
    clip.asset_id = asset.id
    clip.source_sha256 = asset.source_sha256
    clip.status = "ready_new"
    await db_session.commit()

    inventory = await client.get("/api/podcast-review/inventory")
    assert inventory.status_code == 200
    assert inventory.json()["new_count"] == 1
    assert inventory.json()["due_count"] == 0

    session = await client.post(
        "/api/podcast-review/sessions",
        json={"queue_kind": "new", "limit": 20},
    )
    assert session.status_code == 200
    session_item = session.json()["items"][0]
    answer = await client.post(
        f"/api/podcast-review/sessions/{session.json()['id']}/items/{session_item['id']}/answer",
        json={
            "outcome": "understood",
            "assistance": {"transcript": True},
        },
    )
    assert answer.status_code == 200
    assert answer.json()["rating"] == "Hard"
    assert answer.json()["session"]["status"] == "completed"


@pytest.mark.asyncio
async def test_clip_asset_is_private_and_immutable(
    client, db_session, monkeypatch: pytest.MonkeyPatch, tmp_path
):
    asset_file = tmp_path / "clip.wav"
    asset_file.write_bytes(b"private-audio")
    asset = PodcastReviewClipAsset(
        owner_user_id="default_user",
        sha256="d" * 64,
        source_sha256="4" * 64,
        relative_path="default/clip.m4a",
        mime_type="audio/mp4",
        byte_size=asset_file.stat().st_size,
        duration_seconds=8,
    )
    db_session.add(asset)
    await db_session.flush()
    monkeypatch.setattr(podcast_review_router, "asset_path", lambda _path: asset_file)

    async def default_user():
        return "default_user"

    app.dependency_overrides[get_current_user_id_with_access_or_refresh] = default_user
    response = await client.get(f"/api/podcast-review/assets/{asset.id}")
    assert response.status_code == 200
    assert response.content == b"private-audio"
    assert response.headers["etag"] == f'"{asset.sha256}"'
    assert "immutable" in response.headers["cache-control"]

    async def other_user():
        return "other-user"

    app.dependency_overrides[get_current_user_id_with_access_or_refresh] = other_user
    hidden = await client.get(f"/api/podcast-review/assets/{asset.id}")
    assert hidden.status_code == 404
