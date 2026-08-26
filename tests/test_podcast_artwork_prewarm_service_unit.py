import asyncio

import pytest

from app.services.content.podcast.podcast_artwork_prewarm_service import (
    PodcastArtworkPrewarmCoordinator,
)
from app.services.content.podcast.podcast_service import PodcastService


@pytest.mark.asyncio
async def test_new_feed_schedules_feed_and_episode_thumb_prewarm(
    db_session,
):
    scheduled: list[dict] = []
    service = PodcastService(
        artwork_prewarm_scheduler=lambda **kwargs: scheduled.append(kwargs) or 3,
    )

    async def fake_parse_feed(_rss_url: str):
        return {
            "feed": {
                "title": "Example Podcast",
                "description": None,
                "author": None,
                "image_url": "https://cdn.example.com/feed.jpg",
                "website_url": None,
                "category": None,
            },
            "episodes": [
                {
                    "guid": "episode-1",
                    "title": "Episode 1",
                    "description": None,
                    "audio_url": "https://cdn.example.com/episode-1.mp3",
                    "file_size": None,
                    "duration_seconds": 60,
                    "chapters": None,
                    "chapters_source_url": None,
                    "image_url": "https://cdn.example.com/episode-1.jpg",
                    "published_at": None,
                }
            ],
        }

    service.parse_feed = fake_parse_feed
    feed = await service.get_or_create_feed(
        db_session,
        "https://feeds.example.com/example.xml",
    )

    assert feed.id is not None
    assert scheduled == [
        {
            "feed_source_url": "https://cdn.example.com/feed.jpg",
            "episode_source_urls": ["https://cdn.example.com/episode-1.jpg"],
        }
    ]


@pytest.mark.asyncio
async def test_prewarm_prioritizes_feed_and_deduplicates_sources():
    started: list[str] = []
    active = 0
    peak_active = 0

    async def loader(source_url: str, *, variant: str):
        nonlocal active, peak_active
        assert variant == "thumb"
        started.append(source_url)
        active += 1
        peak_active = max(peak_active, active)
        try:
            await asyncio.sleep(0)
            return b"thumb", "image/webp"
        finally:
            active -= 1

    coordinator = PodcastArtworkPrewarmCoordinator(
        loader=loader,
        max_concurrency=1,
        timeout_seconds=1,
    )
    scheduled = coordinator.schedule(
        feed_source_url="https://cdn.example.com/feed.jpg",
        episode_source_urls=[
            "https://cdn.example.com/episode-1.jpg",
            "https://cdn.example.com/feed.jpg",
            "https://cdn.example.com/episode-2.jpg",
        ],
    )

    await coordinator.wait_for_idle()

    assert scheduled == 3
    assert started == [
        "https://cdn.example.com/feed.jpg",
        "https://cdn.example.com/episode-1.jpg",
        "https://cdn.example.com/episode-2.jpg",
    ]
    assert peak_active == 1


@pytest.mark.asyncio
async def test_prewarm_caps_episode_sources_at_thirty():
    loaded: list[str] = []

    async def loader(source_url: str, *, variant: str):
        assert variant == "thumb"
        loaded.append(source_url)
        return b"thumb", "image/webp"

    coordinator = PodcastArtworkPrewarmCoordinator(
        loader=loader,
        max_concurrency=4,
        timeout_seconds=1,
    )
    episode_urls = [
        f"https://cdn.example.com/episode-{index}.jpg" for index in range(35)
    ]

    assert (
        coordinator.schedule(
            feed_source_url="https://cdn.example.com/feed.jpg",
            episode_source_urls=episode_urls,
        )
        == 31
    )
    await coordinator.wait_for_idle()

    assert loaded[0] == "https://cdn.example.com/feed.jpg"
    assert loaded[1:] == episode_urls[:30]


@pytest.mark.asyncio
async def test_prewarm_schedules_deduplicated_generic_batch_up_to_requested_limit():
    loaded: list[str] = []

    async def loader(source_url: str, *, variant: str):
        assert variant == "thumb"
        loaded.append(source_url)
        return b"thumb", "image/webp"

    coordinator = PodcastArtworkPrewarmCoordinator(
        loader=loader,
        max_concurrency=4,
        timeout_seconds=1,
    )
    source_urls = [
        None,
        "",
        "https://cdn.example.com/art-0.jpg",
        "https://cdn.example.com/art-0.jpg",
        *(f"https://cdn.example.com/art-{index}.jpg" for index in range(1, 60)),
    ]

    assert coordinator.schedule_sources(source_urls, max_sources=50) == 50
    await coordinator.wait_for_idle()

    assert len(loaded) == 50
    assert len(set(loaded)) == 50
    assert "https://cdn.example.com/art-49.jpg" in loaded
    assert "https://cdn.example.com/art-50.jpg" not in loaded


@pytest.mark.asyncio
async def test_prewarm_timeout_is_best_effort_and_does_not_escape():
    cancelled = False

    async def loader(_source_url: str, *, variant: str):
        nonlocal cancelled
        assert variant == "thumb"
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled = True
            raise

    coordinator = PodcastArtworkPrewarmCoordinator(
        loader=loader,
        max_concurrency=1,
        timeout_seconds=0.01,
    )
    assert coordinator.schedule(feed_source_url="https://cdn.example.com/feed.jpg") == 1

    await coordinator.wait_for_idle()

    assert cancelled is True
