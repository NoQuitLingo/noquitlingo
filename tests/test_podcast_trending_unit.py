import json
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

import pytest

from app.services.content.podcast import podcast_trending
from app.services.content.podcast.podcast_trending import (
    PodcastTrendingService,
    enrich_trending_results_from_lookup,
)


def _build_chart_items(count=20):
    return [
        {
            "id": 1000 + index,
            "name": f"Podcast {index}",
            "artistName": "Example",
            "artworkUrl100": f"https://cdn.example.com/{index}-100.jpg",
            "genres": [{"name": "Education"}],
        }
        for index in range(count)
    ]


def _build_lookup_items(count=20):
    return [
        {
            "collectionId": 1000 + index,
            "feedUrl": f"https://example.com/{index}.xml",
            "artworkUrl600": f"https://cdn.example.com/{index}-600.jpg",
        }
        for index in range(count)
    ]


def _build_fake_client(
    chart_items,
    lookup_items,
    *,
    lookup_failures=0,
    chart_failure=False,
):
    class FakeResponse:
        def __init__(self, payload):
            self.status_code = 200
            self._payload = payload
            self._body = json.dumps(payload).encode("utf-8")
            self.headers = {"Content-Length": str(len(self._body))}

        def raise_for_status(self):
            return None

        async def aiter_bytes(self, chunk_size=65536):
            yield self._body

        def json(self):
            return self._payload

    class FakeClient:
        lookup_attempts = 0
        lookup_failures_remaining = lookup_failures

        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, traceback):
            return False

        @asynccontextmanager
        async def stream(self, method, url, **kwargs):
            _ = method, kwargs
            yield await self.get(url)

        async def get(self, url):
            if "/podcasts/top/" in url:
                if chart_failure:
                    raise RuntimeError("chart unavailable")
                return FakeResponse({"feed": {"results": chart_items}})
            if "itunes.apple.com/lookup" in url:
                type(self).lookup_attempts += 1
                if type(self).lookup_failures_remaining > 0:
                    type(self).lookup_failures_remaining -= 1
                    raise RuntimeError("temporary lookup failure")
                return FakeResponse({"results": lookup_items})
            raise AssertionError(f"Unexpected URL: {url}")

    return FakeClient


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
    tmp_path,
):
    chart_items = _build_chart_items()
    lookup_items = _build_lookup_items()
    FakeClient = _build_fake_client(
        chart_items,
        lookup_items,
        lookup_failures=1,
    )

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
    service = PodcastTrendingService(
        snapshot_path=tmp_path / "podcast-trending-v1.json"
    )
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


@pytest.mark.asyncio
async def test_trending_snapshot_survives_restart_and_failed_refresh(
    monkeypatch,
    tmp_path,
):
    chart_items = _build_chart_items()
    lookup_items = _build_lookup_items()
    snapshot_path = tmp_path / "cache" / "podcast-trending-v1.json"
    SuccessfulClient = _build_fake_client(chart_items, lookup_items)
    monkeypatch.setattr(podcast_trending.httpx, "AsyncClient", SuccessfulClient)

    service = PodcastTrendingService(snapshot_path=snapshot_path)
    expected = await service._fetch_trending_upstream(
        category_id=None,
        limit=20,
        force_refresh=True,
    )

    snapshot_before_failure = snapshot_path.read_bytes()
    snapshot_payload = json.loads(snapshot_before_failure)
    assert snapshot_payload["schema_version"] == 1
    assert snapshot_payload["entries"]["global"]["data"] == expected
    assert all(
        result["is_subscribed"] is False
        for result in snapshot_payload["entries"]["global"]["data"]
    )

    restarted_service = PodcastTrendingService(snapshot_path=snapshot_path)
    restarted_service.cache_ttl = 0
    fetch_uncached = AsyncMock(side_effect=RuntimeError("chart unavailable"))
    monkeypatch.setattr(restarted_service, "_fetch_uncached", fetch_uncached)

    assert await restarted_service.fetch(limit=20) == expected
    fetch_uncached.assert_not_awaited()

    assert await restarted_service.fetch(limit=20, force_refresh=True) == expected
    fetch_uncached.assert_awaited_once()
    assert snapshot_path.read_bytes() == snapshot_before_failure


@pytest.mark.asyncio
async def test_corrupt_trending_snapshot_does_not_block_online_refresh(
    monkeypatch,
    tmp_path,
):
    snapshot_path = tmp_path / "cache" / "podcast-trending-v1.json"
    snapshot_path.parent.mkdir(parents=True)
    snapshot_path.write_text("not-json", encoding="utf-8")
    SuccessfulClient = _build_fake_client(
        _build_chart_items(),
        _build_lookup_items(),
    )
    monkeypatch.setattr(podcast_trending.httpx, "AsyncClient", SuccessfulClient)

    service = PodcastTrendingService(snapshot_path=snapshot_path)
    results = await service._fetch_trending_upstream(
        category_id=None,
        limit=20,
    )

    assert len(results) == 20
    assert all(result["rss_url"] for result in results)
    assert json.loads(snapshot_path.read_text(encoding="utf-8"))["schema_version"] == 1


@pytest.mark.asyncio
async def test_trending_raise_on_failure_does_not_silently_return_empty_results(
    monkeypatch,
    tmp_path,
):
    failing_client = _build_fake_client(
        _build_chart_items(),
        _build_lookup_items(),
        chart_failure=True,
    )
    monkeypatch.setattr(podcast_trending.httpx, "AsyncClient", failing_client)
    service = PodcastTrendingService(snapshot_path=tmp_path / "no-cache.json")

    with pytest.raises(RuntimeError, match="chart unavailable"):
        await service._fetch_trending_upstream(
            category_id=None,
            limit=5,
            raise_on_failure=True,
        )


@pytest.mark.asyncio
async def test_compat_trending_marks_normalized_subscription_identity(
    monkeypatch,
    tmp_path,
):
    service = PodcastTrendingService(snapshot_path=tmp_path / "cache.json")

    async def fake_fetch(**_kwargs):
        return [
            {
                "rss_url": "https://EXAMPLE.com:443/show.xml#fragment",
                "is_subscribed": False,
            },
            {
                "rss_url": "https://other.example.com/show.xml",
                "is_subscribed": False,
            },
        ]

    class FakeScalars:
        @staticmethod
        def all():
            return ["https://example.com/show.xml"]

    class FakeResult:
        @staticmethod
        def scalars():
            return FakeScalars()

    class FakeDb:
        @staticmethod
        async def execute(_statement):
            return FakeResult()

    monkeypatch.setattr(service, "fetch", fake_fetch)

    results = await service.get_trending_podcasts(FakeDb(), user_id="user-1")

    assert [result["is_subscribed"] for result in results] == [True, False]
