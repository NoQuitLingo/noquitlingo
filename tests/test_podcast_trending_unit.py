import pytest

from app.services.content.podcast import podcast_trending
from app.services.content.podcast.podcast_trending import (
    PodcastTrendingService,
    enrich_trending_results_from_lookup,
)


def test_enrich_trending_results_uses_lookup_feed_and_high_resolution_artwork():
    results = [
        {
            "itunes_id": "1200361736",
            "rss_url": None,
            "artwork_url": "https://cdn.example.com/100x100bb.png",
        },
        {
            "itunes_id": "214089682",
            "rss_url": None,
            "artwork_url": "https://cdn.example.com/170x170bb.png",
        },
    ]

    enrich_trending_results_from_lookup(
        results,
        [
            {
                "collectionId": 1200361736,
                "feedUrl": "https://example.com/daily.xml",
                "artworkUrl600": "https://cdn.example.com/daily-600.jpg",
            },
            {
                "collectionId": 214089682,
                "feedUrl": "https://example.com/fresh-air.xml",
            },
        ],
    )

    assert results == [
        {
            "itunes_id": "1200361736",
            "rss_url": "https://example.com/daily.xml",
            "artwork_url": "https://cdn.example.com/daily-600.jpg",
        },
        {
            "itunes_id": "214089682",
            "rss_url": "https://example.com/fresh-air.xml",
            "artwork_url": "https://cdn.example.com/170x170bb.png",
        },
    ]


@pytest.mark.asyncio
async def test_global_trending_recovers_from_incomplete_cache_and_lookup_failure(
    monkeypatch,
):
    chart_items = [
        {
            "id": 1000 + index,
            "name": f"Podcast {index}",
            "artistName": "Example",
            "artworkUrl100": f"https://cdn.example.com/{index}-100.jpg",
            "genres": [{"name": "Education"}],
        }
        for index in range(20)
    ]
    lookup_items = [
        {
            "collectionId": 1000 + index,
            "feedUrl": f"https://example.com/{index}.xml",
            "artworkUrl600": f"https://cdn.example.com/{index}-600.jpg",
        }
        for index in range(20)
    ]

    class FakeResponse:
        def __init__(self, payload):
            self.status_code = 200
            self.headers = {}
            self._payload = payload

        def raise_for_status(self):
            return None

        def json(self):
            return self._payload

    class FakeClient:
        lookup_attempts = 0
        lookup_failures_remaining = 1

        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, traceback):
            return False

        async def get(self, url):
            if "/podcasts/top/" in url:
                return FakeResponse({"feed": {"results": chart_items}})
            if "itunes.apple.com/lookup" in url:
                type(self).lookup_attempts += 1
                if type(self).lookup_failures_remaining > 0:
                    type(self).lookup_failures_remaining -= 1
                    raise RuntimeError("temporary lookup failure")
                return FakeResponse({"results": lookup_items})
            raise AssertionError(f"Unexpected URL: {url}")

    monkeypatch.setattr(podcast_trending.httpx, "AsyncClient", FakeClient)

    incomplete_results = [
        {
            "itunes_id": item["id"],
            "title": item["name"],
            "author": item["artistName"],
            "rss_url": None,
            "artwork_url": item["artworkUrl100"],
            "genre": "Education",
            "is_subscribed": False,
        }
        for item in chart_items
    ]
    service = PodcastTrendingService()
    service._trending_cache["global"] = {
        "timestamp": podcast_trending.utc_now(),
        "requested_limit": 20,
        "data": incomplete_results,
    }

    results = await service._fetch_trending_upstream(
        category_id=None,
        limit=20,
    )

    assert FakeClient.lookup_attempts == 2
    assert all(result["rss_url"] for result in results)
    assert all(result["artwork_url"].endswith("-600.jpg") for result in results)

    service._trending_cache["global"] = {
        "timestamp": podcast_trending.utc_now(),
        "requested_limit": 20,
        "data": incomplete_results,
    }
    FakeClient.lookup_attempts = 0
    FakeClient.lookup_failures_remaining = 2

    unavailable_results = await service._fetch_trending_upstream(
        category_id=None,
        limit=20,
    )

    assert FakeClient.lookup_attempts == 2
    assert unavailable_results == []
