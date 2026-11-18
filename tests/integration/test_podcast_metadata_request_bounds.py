from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.api.routers.content_interfaces import (
    podcast_feed_routes,
    podcast_transcription_routes,
)
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "service_method"),
    [
        ("/api/podcast/feed/1", "get_feed_with_episodes"),
        ("/api/podcast/favorites", "get_favorite_episodes"),
        ("/api/podcast/recently-played", "get_recently_played"),
    ],
)
async def test_episode_pages_enforce_limit_and_admit_boundary(
    client, monkeypatch, path, service_method
):
    result = []
    if service_method == "get_feed_with_episodes":
        result = {
            "feed": SimpleNamespace(
                id=1,
                title="Feed",
                description=None,
                author=None,
                image_url=None,
                rss_url="https://example.com/feed.xml",
                episode_count=0,
                category=None,
            ),
            "episodes": [],
        }
    read = AsyncMock(return_value=result)
    monkeypatch.setattr(podcast_feed_routes.podcast_service, service_method, read)
    for limit in (0, 201):
        response = await client.get(path, params={"limit": limit})
        assert response.status_code == 422
    read.assert_not_awaited()

    response = await client.get(path, params={"limit": 200})
    assert response.status_code == 200
    assert read.await_args.kwargs["limit"] == 200


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "params"),
    [
        ("/api/podcast/feed/1", {"offset": -1}),
        ("/api/podcast/favorites", {"offset": -1}),
        ("/api/podcast/feed/1", {"q": "x" * 301}),
    ],
)
async def test_episode_pages_reject_invalid_offset_and_oversized_query(
    client, path, params
):
    response = await client.get(path, params=params)
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_episode_batch_enforces_body_limit_without_truncating(
    client, monkeypatch
):
    read = AsyncMock(return_value=[])
    monkeypatch.setattr(podcast_feed_routes.podcast_service, "get_episodes_batch", read)
    ids = list(range(1, 201))
    response = await client.post(
        "/api/podcast/episodes/batch", json={"episode_ids": [*ids, 201]}
    )
    assert response.status_code == 422
    read.assert_not_awaited()

    for admitted_ids in (ids, []):
        response = await client.post(
            "/api/podcast/episodes/batch", json={"episode_ids": admitted_ids}
        )
        assert response.status_code == 200
        assert read.await_args.args[2] == admitted_ids


@pytest.mark.asyncio
async def test_transcription_access_retains_403_and_404(
    client, db_session, monkeypatch
):
    monkeypatch.setattr(
        podcast_transcription_routes,
        "_ensure_transcription_provider_configured",
        lambda: None,
    )
    feed = PodcastFeed(rss_url="https://example.com/denied.xml", title="Not subscribed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="denied",
        title="Denied",
        audio_url="https://example.com/audio.mp3",
        transcript_text="Retained private read body",
        transcript_segments=[{"text": "Retained private read body"}],
    )
    db_session.add(episode)
    await db_session.flush()
    episode_id = episode.id
    db_session.expunge_all()

    for requested_id, expected_status in ((episode_id, 403), (-1, 404)):
        response = await client.post(
            f"/api/podcast/episode/{requested_id}/transcription-job", json={}
        )
        assert response.status_code == expected_status
