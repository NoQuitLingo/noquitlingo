import httpx
import pytest

from app.services.content.podcast.discovery import apple_charts
from app.services.content.podcast.discovery.apple import AppleDiscoveryAdapter
from app.services.content.podcast.discovery.apple_charts import AppleChartCache
from app.services.content.podcast.discovery.categories import (
    entry_matches_category,
    map_provider_categories,
    normalize_category_slug,
)
from app.services.content.podcast.discovery.models import (
    PodcastSearchQuery,
    PodcastTrendingQuery,
)
from app.services.content.podcast.discovery.normalization import (
    clean_text,
    coerce_explicit,
    language_matches,
    provider_category_values,
)
from app.services.content.podcast.discovery.podcast_index import (
    PodcastIndexDiscoveryAdapter,
    _cache_ttl_from_headers,
    _parse_retry_after,
)
from app.services.content.podcast.discovery.provider import (
    DiscoveryAuthenticationFailed,
    DiscoveryInvalidResponse,
)


def test_category_and_normalization_helpers_are_provider_neutral():
    assert normalize_category_slug("1304") == "education"
    assert normalize_category_slug("1315") == "science"
    assert normalize_category_slug("1484") == "history"
    assert normalize_category_slug("1487") == "leisure"
    assert normalize_category_slug(" Education ") == "education"
    refs = map_provider_categories(["Education", "language learning", "Education"])
    assert [(ref.slug, ref.name) for ref in refs] == [("education", "Education")]
    assert entry_matches_category(refs, "education") is True
    assert entry_matches_category(refs, "science") is False
    assert clean_text("  <b>Hello</b>\nworld  ", max_length=50) == "Hello world"
    assert coerce_explicit("cleaned") is False
    assert coerce_explicit(1) is True
    assert language_matches("en-US", ("en",)) is True
    assert language_matches(None, ("en",)) is False
    assert provider_category_values({"1304": "Education"}) == ["Education"]


@pytest.mark.asyncio
async def test_apple_search_filters_by_category_explicitness_language_and_rss():
    requests = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            request=request,
            json={
                "results": [
                    {
                        "collectionName": "Allowed",
                        "feedUrl": "https://feeds.example.com/allowed.xml",
                        "artistName": "Author",
                        "artworkUrl600": "https://img.example.com/600.jpg",
                        "collectionExplicitness": "clean",
                        "trackCount": "12",
                        "collectionId": 12,
                        "genres": [{"name": "Education"}],
                    },
                    {
                        "collectionName": "Explicit",
                        "feedUrl": "https://feeds.example.com/explicit.xml",
                        "collectionExplicitness": "explicit",
                        "primaryGenreName": "Education",
                    },
                    {
                        "collectionName": "Other category",
                        "feedUrl": "https://feeds.example.com/news.xml",
                        "primaryGenreName": "News",
                    },
                    {
                        "collectionName": "No category",
                        "feedUrl": "https://feeds.example.com/uncategorized.xml",
                    },
                    {
                        "collectionName": "No RSS",
                        "collectionId": 99,
                        "primaryGenreName": "Education",
                    },
                    {
                        "collectionName": "Wrong language",
                        "feedUrl": "https://feeds.example.com/zh.xml",
                        "primaryGenreName": "Education",
                        "language": "zh-CN",
                    },
                ]
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = AppleDiscoveryAdapter(client=client)
        entries = await adapter.search(
            PodcastSearchQuery(
                query="learn",
                limit=10,
                category_slug="education",
                allowed_languages=("en",),
                allow_explicit=False,
            )
        )

    assert len(entries) == 1
    assert entries[0].rss_url == "https://feeds.example.com/allowed.xml"
    assert entries[0].artwork_url.endswith("600.jpg")
    assert entries[0].episode_count == 12
    assert entries[0].itunes_id == 12
    assert entries[0].categories[0].slug == "education"
    assert requests[0].url.params["genreId"] == "1304"
    assert requests[0].url.params["explicit"] == "No"
    assert requests[0].url.params["media"] == "podcast"
    assert requests[0].url.params["lang"] == "en_us"


@pytest.mark.asyncio
async def test_apple_trending_uses_category_adapter_and_surfaces_provider_errors():
    calls = []

    class _ChartCache:
        async def fetch(self, **kwargs):
            calls.append(kwargs)
            return [
                {
                    "collectionName": "Science Show",
                    "feedUrl": "https://feeds.example.com/science.xml",
                    "primaryGenreName": "Science",
                }
            ]

    adapter = AppleDiscoveryAdapter(chart_cache=_ChartCache())
    entries = await adapter.trending(
        PodcastTrendingQuery(
            limit=5,
            category_slug="science",
            allowed_languages=("en",),
            allow_explicit=False,
        )
    )

    assert entries[0].categories[0].slug == "science"
    assert calls == [
        {
            "category_id": "1533",
            "limit": 5,
            "country": "US",
            "raise_on_failure": True,
        }
    ]


@pytest.mark.asyncio
async def test_podcast_index_search_filters_language_category_explicit_dead_duplicate():
    requests = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            request=request,
            headers={"Cache-Control": "max-age=60"},
            json={
                "status": "true",
                "feeds": [
                    {
                        "title": "Good",
                        "url": "https://feeds.example.com/good.xml",
                        "language": "en-US",
                        "categories": {"1304": "Education"},
                        "explicit": 0,
                        "episodeCount": "4",
                    },
                    {
                        "title": "Wrong language",
                        "url": "https://feeds.example.com/zh.xml",
                        "language": "zh-CN",
                        "categories": {"1304": "Education"},
                    },
                    {
                        "title": "Explicit",
                        "url": "https://feeds.example.com/explicit.xml",
                        "language": "en",
                        "explicit": True,
                    },
                    {
                        "title": "Dead",
                        "url": "https://feeds.example.com/dead.xml",
                        "language": "en",
                        "dead": True,
                    },
                    {
                        "title": "Duplicate",
                        "url": "https://feeds.example.com/dup.xml",
                        "language": "en",
                        "duplicateOf": 123,
                    },
                ],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = PodcastIndexDiscoveryAdapter(
            api_key="key",
            api_secret="secret",
            user_agent="test",
            client=client,
            allow_test_base_url=True,
            base_url="https://test.invalid/api/1.0",
            retry_count=0,
        )
        entries = await adapter.search(
            PodcastSearchQuery(
                query="learn",
                limit=5,
                category_slug="education",
                allowed_languages=("en",),
                allow_explicit=False,
            )
        )

    assert [entry.title for entry in entries] == ["Good"]
    assert entries[0].language == "en-us"
    assert entries[0].episode_count == 4
    assert requests[0].url.params["q"] == "learn"
    assert requests[0].url.params["clean"] == ""
    # Category/language filtering uses a bounded candidate expansion.
    assert requests[0].url.params["max"] == "20"


@pytest.mark.asyncio
async def test_podcast_index_trending_maps_category_language_and_since():
    requests = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, request=request, json={"feeds": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = PodcastIndexDiscoveryAdapter(
            api_key="key",
            api_secret="secret",
            user_agent="test",
            client=client,
            allow_test_base_url=True,
            base_url="https://test.invalid/api/1.0",
            retry_count=0,
        )
        await adapter.trending(
            PodcastTrendingQuery(
                limit=7,
                category_slug="science",
                allowed_languages=("en",),
                allow_explicit=True,
                since=123,
            )
        )

    params = requests[0].url.params
    assert params["max"] == "7"
    assert params["lang"] == "en"
    assert params["cat"] == "Science"
    assert params["since"] == "123"
    assert "clean" not in params


@pytest.mark.asyncio
async def test_podcast_index_uses_twelve_hour_cache_without_upstream_directives():
    requests = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, request=request, json={"feeds": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = PodcastIndexDiscoveryAdapter(
            api_key="key",
            api_secret="secret",
            user_agent="test",
            client=client,
            allow_test_base_url=True,
            base_url="https://test.invalid/api/1.0",
            retry_count=0,
        )
        query = PodcastTrendingQuery(
            limit=7,
            category_slug="science",
            allowed_languages=("en",),
            allow_explicit=False,
        )
        await adapter.trending(query)
        await adapter.trending(query)

    assert len(requests) == 1


@pytest.mark.asyncio
async def test_podcast_index_retries_rate_limit_and_parses_retry_after():
    attempts = 0
    sleeps = []

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(
                429,
                request=request,
                headers={"Retry-After": "3"},
            )
        return httpx.Response(200, request=request, json={"feeds": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        adapter = PodcastIndexDiscoveryAdapter(
            api_key="key",
            api_secret="secret",
            user_agent="test",
            client=client,
            allow_test_base_url=True,
            base_url="https://test.invalid/api/1.0",
            retry_count=1,
            sleep_fn=lambda seconds: _record_sleep(sleeps, seconds),
            jitter_fn=lambda _low, _high: 0.0,
        )
        result = await adapter.trending(
            PodcastTrendingQuery(
                limit=1,
                category_slug=None,
                allowed_languages=(),
                allow_explicit=False,
            )
        )

    assert result == []
    assert attempts == 2
    assert sleeps == [3.0]


@pytest.mark.asyncio
async def test_podcast_index_auth_and_invalid_json_are_typed_errors():
    async def auth_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(auth_handler)) as client:
        adapter = PodcastIndexDiscoveryAdapter(
            api_key="key",
            api_secret="secret",
            user_agent="test",
            client=client,
            allow_test_base_url=True,
            base_url="https://test.invalid/api/1.0",
            retry_count=0,
        )
        with pytest.raises(DiscoveryAuthenticationFailed):
            await adapter.trending(
                PodcastTrendingQuery(
                    limit=1,
                    category_slug=None,
                    allowed_languages=(),
                    allow_explicit=False,
                )
            )

    async def invalid_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, request=request, content=b"not-json")

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(invalid_handler)
    ) as client:
        adapter = PodcastIndexDiscoveryAdapter(
            api_key="key",
            api_secret="secret",
            user_agent="test",
            client=client,
            allow_test_base_url=True,
            base_url="https://test.invalid/api/1.0",
            retry_count=0,
        )
        with pytest.raises(DiscoveryInvalidResponse):
            await adapter.trending(
                PodcastTrendingQuery(
                    limit=1,
                    category_slug=None,
                    allowed_languages=(),
                    allow_explicit=False,
                )
            )


@pytest.mark.asyncio
async def test_apple_chart_cache_owns_lookup_enrichment_and_snapshot(
    monkeypatch,
    tmp_path,
):
    real_client = httpx.AsyncClient
    requests = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/podcasts.json"):
            return httpx.Response(
                200,
                request=request,
                json={
                    "feed": {
                        "results": [
                            {
                                "id": 101,
                                "name": "Chart show",
                                "artistName": "Author",
                                "artworkUrl100": "https://img.example/100.jpg",
                            }
                        ]
                    }
                },
            )
        if request.url.path == "/lookup":
            return httpx.Response(
                200,
                request=request,
                json={
                    "results": [
                        {
                            "collectionId": 101,
                            "feedUrl": "https://feeds.example/show.xml",
                            "artworkUrl600": "https://img.example/600.jpg",
                            "collectionExplicitness": "clean",
                            "trackCount": 8,
                        }
                    ]
                },
            )
        raise AssertionError(f"Unexpected Apple URL: {request.url}")

    class _Client:
        def __init__(self, **kwargs):
            self._client = real_client(
                transport=httpx.MockTransport(handler),
                **kwargs,
            )

        async def __aenter__(self):
            await self._client.__aenter__()
            return self

        async def __aexit__(self, exc_type, exc, traceback):
            return await self._client.__aexit__(exc_type, exc, traceback)

        def stream(self, *args, **kwargs):
            return self._client.stream(*args, **kwargs)

    monkeypatch.setattr(apple_charts.httpx, "AsyncClient", _Client)
    cache = AppleChartCache(snapshot_path=tmp_path / "charts.json")

    first = await cache.fetch(limit=20)
    second = await cache.fetch(limit=20)

    assert first[0]["rss_url"] == "https://feeds.example/show.xml"
    assert first[0]["artwork_url"] == "https://img.example/600.jpg"
    assert first[0]["episode_count"] == 8
    assert second == first
    assert len(requests) == 2
    assert (tmp_path / "charts.json").is_file()


@pytest.mark.asyncio
async def test_apple_refresh_schedules_only_us_global_top_fifty_artwork(
    monkeypatch,
    tmp_path,
):
    scheduled_batches: list[list[str | None]] = []

    def schedule_artwork(source_urls):
        batch = list(source_urls)
        scheduled_batches.append(batch)
        return len(batch)

    cache = AppleChartCache(
        snapshot_path=tmp_path / "charts.json",
        artwork_prewarm_scheduler=schedule_artwork,
    )
    cache.category_ids = ("1301", "1303")
    fetch_calls: list[tuple[str, str | None]] = []

    async def fake_fetch(**kwargs):
        country = kwargs["country"]
        category_id = kwargs["category_id"]
        fetch_calls.append((country, category_id))
        if category_id is not None:
            return [{"artwork_url": f"https://img.example/{category_id}.jpg"}]
        return [
            {"artwork_url": f"https://img.example/global-{index}.jpg"}
            for index in range(60)
        ]

    async def no_sleep(_seconds):
        return None

    monkeypatch.setattr(cache, "fetch", fake_fetch)
    monkeypatch.setattr(apple_charts.asyncio, "sleep", no_sleep)

    await cache.refresh(country="us")

    assert fetch_calls == [("US", None), ("US", "1301"), ("US", "1303")]
    assert len(scheduled_batches) == 1
    assert len(scheduled_batches[0]) == 50
    assert scheduled_batches[0][0] == "https://img.example/global-0.jpg"
    assert scheduled_batches[0][-1] == "https://img.example/global-49.jpg"
    assert all("1301" not in value for value in scheduled_batches[0] if value)


@pytest.mark.asyncio
async def test_apple_refresh_isolates_scheduler_failure_and_skips_non_us(
    monkeypatch,
    tmp_path,
):
    scheduler_calls = 0

    def failing_scheduler(_source_urls):
        nonlocal scheduler_calls
        scheduler_calls += 1
        raise RuntimeError("scheduler unavailable")

    cache = AppleChartCache(
        snapshot_path=tmp_path / "charts.json",
        artwork_prewarm_scheduler=failing_scheduler,
    )
    cache.category_ids = ("1301",)
    fetch_calls: list[tuple[str, str | None]] = []

    async def fake_fetch(**kwargs):
        fetch_calls.append((kwargs["country"], kwargs["category_id"]))
        return [{"artwork_url": "https://img.example/global.jpg"}]

    async def no_sleep(_seconds):
        return None

    monkeypatch.setattr(cache, "fetch", fake_fetch)
    monkeypatch.setattr(apple_charts.asyncio, "sleep", no_sleep)

    await cache.refresh(country="US")
    await cache.refresh(country="CA")

    assert scheduler_calls == 1
    assert fetch_calls == [
        ("US", None),
        ("US", "1301"),
        ("CA", None),
        ("CA", "1301"),
    ]


def test_podcast_index_cache_header_and_retry_after_parsers():
    assert (
        _cache_ttl_from_headers(
            {"Cache-Control": "public, max-age=120"}, now=100, maximum=60
        )
        == 60
    )
    assert (
        _cache_ttl_from_headers({"Cache-Control": "no-store"}, now=100, maximum=60)
        is None
    )
    assert _parse_retry_after("2", now=0) == 2
    assert _parse_retry_after("not-a-date", now=0) is None


async def _record_sleep(target: list[float], seconds: float):
    target.append(seconds)
