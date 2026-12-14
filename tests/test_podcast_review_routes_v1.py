from datetime import UTC, datetime
import pytest
from sqlalchemy import select

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.learning.podcast_review_orm import (
    PodcastReviewClip,
    PodcastReviewClipAsset,
)


@pytest.mark.asyncio
async def test_recent_clip_without_transcript_is_idempotent_and_reviewable(
    client, db_session
):
    episode = await _episode(db_session)
    episode.transcript_status = "pending"
    episode.transcript_segments = None
    await db_session.flush()
    payload = {
        "capture_id": "capture-123",
        "learning_language": "en",
        "content_language": "en-US",
        "start_seconds": 21.25,
        "end_seconds": 36.25,
        "transcript": "The same frozen segment.",
        # Adjacent words stay distinct, even at the end of a prepared WAV
        # that slightly outlasts the 15-second source range.
        "timed_spans": [
            {"text_start": 9, "text_end": 15, "start_ms": 14315, "end_ms": 14800},
            {"text_start": 16, "text_end": 23, "start_ms": 14800, "end_ms": 15060},
        ],
        "source_sha256": "7" * 64,
    }
    path = f"/api/podcast-review/episodes/{episode.id}/recent-clips"
    first = await client.post(path, json=payload)
    assert first.status_code == 200, first.text
    clip_id = first.json()["id"]
    assert first.json()["status"] == "awaiting_upload"
    assert first.json()["is_manual"] is True
    assert first.json()["timed_spans"] == payload["timed_spans"]
    again = await client.post(path, json=payload)
    assert again.json() == first.json()
    assert (
        await client.post(path, json={**payload, "transcript": "  "})
    ).status_code == 422
    assert (
        await client.post(path, json={**payload, "end_seconds": 40})
    ).status_code == 422
    row = await db_session.get(PodcastReviewClip, clip_id)
    assert row.plan_id is None and row.origin == "recent_capture"
    assert row.transcript == payload["transcript"]
    assert (await client.get("/api/podcast-review/inventory")).json()[
        "pending_sync_count"
    ] == 1
    # Asset byte preparation is covered by the managed-asset integration lane.
    # This proves ordinary inventory/session projections don't require a Plan.
    row.status = "ready_new"
    await db_session.commit()
    assert (await client.get("/api/podcast-review/inventory")).json()["first_new_clip"][
        "id"
    ] == clip_id
    session = await client.post(
        "/api/podcast-review/sessions", json={"queue_kind": "new"}
    )
    assert session.status_code == 200, session.text
    assert session.json()["items"][0]["clip"]["transcript"] == payload["transcript"]
    assert session.json()["items"][0]["clip"]["timed_spans"] == payload["timed_spans"]
    # A rollback is terminal for this externally transacted fixture. Exercise
    # the conflict last, after checking all persisted projections.
    assert (
        await client.post(path, json={**payload, "source_sha256": "8" * 64})
    ).status_code == 409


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
async def test_episode_lookups_bind_to_the_published_track_or_recent_capture(
    client, db_session
):
    episode = await _episode(db_session)
    request = {
        "operation_id": "listen",
        "source_type": "podcast",
        "source_id": str(episode.id),
        "content_revision": episode.transcript_revision,
        "content_language": "en",
        "learning_language": "en",
        "item_type": "word",
        "word": "sentence",
        "context_sentence": "Sentence 2",
    }
    url = "/api/vocabulary/log"
    published = episode.transcript_segments
    episode.transcript_segments = None
    episode.transcript_revision = "missing"
    await db_session.commit()
    capture = {
        **request,
        "operation_id": "clip",
        "content_revision": "df77424b-a34c-8920-832a-a2b707961a8c",
    }
    assert (await client.post(url, json=capture)).status_code == 201
    episode.transcript_segments = published
    episode.transcript_revision = request["content_revision"]
    await db_session.commit()
    response = await client.post(url, json=request)
    assert response.status_code == 201, response.text
    episode.transcript_segments = [
        {"text": "El pan está en la mesa.", "language": "es"}
    ]
    episode.transcript_revision = "f" * 64
    await db_session.commit()
    assert (await client.post(url, json=request)).json() == response.json()
    forged = {**request, "operation_id": "forged", "content_revision": "f" * 64}
    assert (await client.post(url, json=forged)).status_code == 409


@pytest.mark.asyncio
async def test_podcast_review_api_first_answer_workflow(client, db_session):
    episode = await _episode(db_session)
    episode.transcript_segments = [
        {
            "start_time": 34,
            "end_time": 38,
            "text": "🐦 Turn left.",
            "timed_spans": [
                {"text_start": 2, "text_end": 6, "start_ms": 34500, "end_ms": 35125},
                {"text_start": 7, "text_end": 11, "start_ms": 35125, "end_ms": 35545},
            ],
        }
    ]
    await db_session.commit()

    evidence = await client.put(
        f"/api/podcast-review/episodes/{episode.id}/evidence",
        json={
            "session_key": "session:router",
            "evidence_key": "manual:router",
            "learning_language": "en",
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
            "learning_language": "en",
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
    saved = confirmed.json()["clips"][0]
    assert saved["status"] == "awaiting_upload"
    assert (
        saved["learning_language"]
        == plan.json()["learning_language"]
        == evidence.json()["learning_language"]
        == "en"
    )
    assert (
        saved["transcript_revision"]
        == plan.json()["transcript_revision"]
        == evidence.json()["transcript_revision"]
    )
    assert saved["transcript"] == "🐦 Turn left."
    assert saved["timed_spans"] == [
        {
            "text_start": 2,
            "text_end": 6,
            "start_ms": 34500 - round(saved["start_seconds"] * 1000),
            "end_ms": 35125 - round(saved["start_seconds"] * 1000),
        },
        {
            "text_start": 7,
            "text_end": 11,
            "start_ms": 35125 - round(saved["start_seconds"] * 1000),
            "end_ms": 35545 - round(saved["start_seconds"] * 1000),
        },
    ]
    assert plan.json()["candidates"][0]["minimum_coverage"] == 0

    # An empty next draft still exposes unfinished audio from the saved batch.
    next_plan = await client.post(
        f"/api/podcast-review/episodes/{episode.id}/plans",
        json={
            "session_key": "session:router",
            "coverage": 1,
            "learning_language": "en",
        },
    )
    assert next_plan.status_code == 200
    assert next_plan.json()["status"] == "draft"
    assert next_plan.json()["candidate_count"] == 0
    assert next_plan.json()["selected_count"] == 0
    assert [clip["id"] for clip in next_plan.json()["pending_clips"]] == [
        confirmed.json()["clips"][0]["id"]
    ]

    # This externally transacted fixture owns the learning workflow only.
    # Real upload failures, persistence and private byte reads run with independent
    # service sessions in integration/test_managed_podcast_review_routes.py.
    clip = await db_session.scalar(
        select(PodcastReviewClip).where(PodcastReviewClip.user_id == "default_user")
    )
    assert clip is not None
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
    assert session_item["clip"]["timed_spans"] == saved["timed_spans"]
    assert session_item["clip"]["duration_seconds"] == asset.duration_seconds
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
    refreshed = await client.post(
        f"/api/podcast-review/episodes/{episode.id}/plans",
        json={
            "session_key": "session:router",
            "coverage": 3,
            "learning_language": "en",
        },
    )
    assert refreshed.status_code == 200
    assert refreshed.json()["pending_clips"] == []
    assert refreshed.json()["candidates"] == []
