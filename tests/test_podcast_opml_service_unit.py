from datetime import datetime, timezone
from xml.etree import ElementTree as ET

import pytest
from sqlalchemy import select

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast.podcast_service import PodcastService


def _opml(*rss_urls: str) -> str:
    outlines = "\n".join(
        f'<outline text="Feed {index}" title="Feed {index}" '
        f'type="rss" xmlUrl="{rss_url}" />'
        for index, rss_url in enumerate(rss_urls, start=1)
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Subscriptions</title></head>
  <body>{outlines}</body>
</opml>"""


def _parsed_feed_payload(rss_url: str) -> dict:
    return {
        "feed": {
            "title": f"Parsed {rss_url}",
            "description": "Imported from OPML",
            "author": "NoQuitLingo",
            "image_url": "https://example.com/feed.jpg",
            "website_url": "https://example.com",
            "category": "Education",
        },
        "episodes": [
            {
                "guid": f"{rss_url}#episode-1",
                "title": "Episode 1",
                "description": "Episode description",
                "audio_url": "https://example.com/audio.mp3",
                "file_size": 1234,
                "duration_seconds": 300,
                "chapters": [{"start": "00:00:00", "title": "Opening"}],
                "image_url": "https://example.com/episode.jpg",
                "published_at": datetime(2026, 7, 1, tzinfo=timezone.utc),
            }
        ],
    }


@pytest.mark.asyncio
async def test_opml_import_export_persists_local_subscription_metadata(db_session):
    service = PodcastService()
    rss_url = "https://example.com/feed.xml"
    parsed_urls: list[str] = []

    async def fake_parse_feed(url: str):
        parsed_urls.append(url)
        return _parsed_feed_payload(url)

    service.feed.parse_feed = fake_parse_feed

    imported = await service.import_opml(
        db_session,
        user_id="local-profile-1",
        opml_content=_opml(rss_url, rss_url),
    )
    persisted_feed = await db_session.scalar(
        select(PodcastFeed).where(PodcastFeed.rss_url == rss_url)
    )

    assert imported == {
        "total": 2,
        "imported": 1,
        "skipped": 1,
        "errors": [],
    }
    assert parsed_urls == [rss_url]
    assert persisted_feed is not None
    assert persisted_feed.episode_count == 1
    persisted_episode = await db_session.scalar(
        select(PodcastEpisode).where(PodcastEpisode.feed_id == persisted_feed.id)
    )
    assert persisted_episode is not None
    assert persisted_episode.chapters == [{"start": "00:00:00", "title": "Opening"}]

    exported = await service.export_opml(db_session, user_id="local-profile-1")
    root = ET.fromstring(exported)
    outlines = [outline for outline in root.iter("outline") if outline.get("xmlUrl")]

    assert len(outlines) == 1
    assert outlines[0].get("xmlUrl") == rss_url
    assert outlines[0].get("title") == f"Parsed {rss_url}"


@pytest.mark.asyncio
async def test_opml_import_can_subscribe_existing_local_feed_without_network(
    db_session,
):
    service = PodcastService()
    rss_url = "https://example.com/existing.xml"
    db_session.add(
        PodcastFeed(
            rss_url=rss_url,
            title="Existing Feed",
            description=None,
            author=None,
            image_url=None,
            website_url=None,
            category=None,
            episode_count=7,
        )
    )
    await db_session.flush()

    async def fail_parse_feed(_url: str):
        raise AssertionError("existing local feed should not be parsed again")

    service.feed.parse_feed = fail_parse_feed

    imported = await service.import_opml(
        db_session,
        user_id="local-profile-1",
        opml_content=_opml(rss_url),
    )
    subscriptions = await service.get_subscriptions(
        db_session,
        user_id="local-profile-1",
    )
    persisted_count = await service.get_feed_episode_count(
        db_session,
        feed_id=subscriptions[0]["id"],
    )

    assert imported["imported"] == 1
    assert imported["skipped"] == 0
    assert imported["errors"] == []
    assert [item["rss_url"] for item in subscriptions] == [rss_url]
    assert [item["episode_count"] for item in subscriptions] == [7]
    assert persisted_count == 7
