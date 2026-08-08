from dataclasses import dataclass

import pytest

from app.models.content.podcast_orm import (
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.services.content.podcast.discovery.metrics import (
    PODCAST_DISCOVERY_FALLBACK_TOTAL,
    PODCAST_DISCOVERY_REQUESTS_TOTAL,
    InMemoryPodcastDiscoveryMetricSink,
    PodcastDiscoveryMetrics,
)
from app.services.content.podcast.discovery.models import (
    PodcastDiscoveryEntry,
    PodcastDiscoveryPolicy,
    PodcastDiscoveryProviderDescriptor,
    PodcastSearchQuery,
)
from app.services.content.podcast.discovery.policy import (
    PodcastDiscoveryRuntimeConfig,
)
from app.services.content.podcast.discovery.provider import DiscoveryUnavailable
from app.services.content.podcast.discovery.service import PodcastDiscoveryService


@dataclass
class _Provider:
    provider_id: str
    entries: list[PodcastDiscoveryEntry]
    error: Exception | None = None
    calls: int = 0

    @property
    def descriptor(self):
        return PodcastDiscoveryProviderDescriptor(
            id=self.provider_id,
            configured=True,
        )

    async def search(self, query):
        self.calls += 1
        if self.error is not None:
            raise self.error
        return list(self.entries)

    async def trending(self, query):
        return await self.search(query)

    async def aclose(self):
        return None


@dataclass
class _RefreshingProvider(_Provider):
    refresh_calls: int = 0

    async def start_cache_refresher(self, *, initial_delay: int = 0):
        self.refresh_calls += 1


def _policy(primary="apple", fallback=None):
    return PodcastDiscoveryPolicy(
        primary_provider=primary,
        fallback_provider=fallback,
        allowed_languages=("en",),
        allow_explicit=False,
    )


def _entry(url: str, title: str = "Show"):
    return PodcastDiscoveryEntry(
        title=title,
        rss_url=url,
        language="en",
    )


@pytest.mark.asyncio
async def test_service_returns_zero_results_without_fallback(monkeypatch):
    primary = _Provider("apple", [])
    fallback = _Provider("podcast_index", [_entry("https://fallback.example/feed")])
    monkeypatch.setattr(
        "app.services.content.podcast.discovery.service.get_podcast_discovery_runtime_config",
        lambda: PodcastDiscoveryRuntimeConfig(
            enabled_providers=("apple", "podcast_index"),
            default_provider="apple",
            fallback_provider="podcast_index",
            timeout_seconds=10,
            max_results=20,
        ),
    )
    service = PodcastDiscoveryService({"apple": primary, "podcast_index": fallback})

    result = await service.search(
        object(),
        "u1",
        _policy(fallback="podcast_index"),
        PodcastSearchQuery("none", 5, None, ("en",), False),
    )

    assert result == []
    assert primary.calls == 1
    assert fallback.calls == 0


@pytest.mark.asyncio
async def test_service_fallback_shares_one_total_budget_and_records_metrics(
    db_session,
    monkeypatch,
):
    clock = [0.0]

    def monotonic():
        return clock[0]

    class _SlowPrimary(_Provider):
        async def search(self, query):
            self.calls += 1
            clock[0] = 3.0
            raise DiscoveryUnavailable("temporary")

    primary = _SlowPrimary("apple", [])
    fallback = _Provider("podcast_index", [_entry("https://fallback.example/feed")])
    sink = InMemoryPodcastDiscoveryMetricSink()
    metrics = PodcastDiscoveryMetrics(sink)
    monkeypatch.setattr(
        "app.services.content.podcast.discovery.service.get_podcast_discovery_runtime_config",
        lambda: PodcastDiscoveryRuntimeConfig(
            enabled_providers=("apple", "podcast_index"),
            default_provider="apple",
            fallback_provider="podcast_index",
            timeout_seconds=5,
            max_results=20,
        ),
    )
    service = PodcastDiscoveryService(
        {"apple": primary, "podcast_index": fallback},
        monotonic_fn=monotonic,
        metrics=metrics,
    )

    result = await service.search(
        db_session,
        "u1",
        _policy(fallback="podcast_index"),
        PodcastSearchQuery("q", 5, None, ("en",), False),
    )

    assert [item.rss_url for item in result] == ["https://fallback.example/feed"]
    snapshot = sink.snapshot()
    request_keys = [
        key for key in snapshot.counters if key[0] == PODCAST_DISCOVERY_REQUESTS_TOTAL
    ]
    assert len(request_keys) == 2
    fallback_key = next(
        key for key in snapshot.counters if key[0] == PODCAST_DISCOVERY_FALLBACK_TOTAL
    )
    assert snapshot.counters[fallback_key] == 1


@pytest.mark.asyncio
async def test_service_normalizes_rss_deduplicates_and_enriches_subscriptions(
    db_session,
):
    current_feed = PodcastFeed(
        rss_url="https://feeds.example.com/current.xml",
        title="Current",
    )
    alias_feed = PodcastFeed(
        rss_url="https://feeds.example.com/old.xml",
        title="Alias",
    )
    db_session.add_all([current_feed, alias_feed])
    await db_session.flush()
    db_session.add_all(
        [
            PodcastFeedSubscription(user_id="u1", feed_id=current_feed.id),
            PodcastFeedSubscription(user_id="u1", feed_id=alias_feed.id),
        ]
    )
    await db_session.flush()

    entries = [
        _entry("https://feeds.example.com/current.xml", "Current"),
        _entry(
            "https://feeds.example.com:443/current.xml#fragment",
            "Duplicate",
        ),
        _entry("https://feeds.example.com/old.xml", "Alias"),
        _entry("ftp://unsafe.example/feed", "Unsafe"),
    ]
    provider = _Provider("apple", entries)
    service = PodcastDiscoveryService({"apple": provider})

    result = await service.search(
        db_session,
        "u1",
        _policy(fallback=None),
        PodcastSearchQuery("q", 10, None, (), False),
    )

    assert [item.title for item in result] == ["Current", "Alias"]
    assert all(item.is_subscribed for item in result)


@pytest.mark.asyncio
async def test_service_starts_cache_refreshers_only_for_enabled_providers(monkeypatch):
    apple = _RefreshingProvider("apple", [])
    podcast_index = _RefreshingProvider("podcast_index", [])
    monkeypatch.setattr(
        "app.services.content.podcast.discovery.service.get_podcast_discovery_runtime_config",
        lambda: PodcastDiscoveryRuntimeConfig(
            enabled_providers=("podcast_index",),
            default_provider="podcast_index",
            fallback_provider=None,
            timeout_seconds=5,
            max_results=20,
        ),
    )
    service = PodcastDiscoveryService({"apple": apple, "podcast_index": podcast_index})

    await service.start_cache_refreshers(initial_delay=10)

    assert apple.refresh_calls == 0
    assert podcast_index.refresh_calls == 1
