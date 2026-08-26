from app.services.content.podcast.discovery.metrics import (
    PODCAST_DISCOVERY_AUTH_FAILURES_TOTAL,
    PODCAST_DISCOVERY_CACHE_TOTAL,
    PODCAST_DISCOVERY_DURATION_SECONDS,
    PODCAST_DISCOVERY_RATE_LIMITED_TOTAL,
    PODCAST_DISCOVERY_RESULTS_COUNT,
    PODCAST_DISCOVERY_REQUESTS_TOTAL,
    InMemoryPodcastDiscoveryMetricSink,
    PodcastDiscoveryMetrics,
)


def test_discovery_metrics_use_only_bounded_provider_operation_labels():
    sink = InMemoryPodcastDiscoveryMetricSink()
    metrics = PodcastDiscoveryMetrics(sink)

    metrics.record_request(
        provider="podcast_index",
        operation="search",
        outcome="discovery_authentication_failed",
        duration_seconds=-2,
        result_count=-4,
    )
    metrics.record_request(
        provider="podcast_index",
        operation="trending",
        outcome="discovery_rate_limited",
        duration_seconds=1.25,
    )
    metrics.record_cache(provider="podcast_index", hit=True)
    metrics.record_cache(provider="podcast_index", hit=False)

    snapshot = sink.snapshot()
    request_labels = [
        labels
        for name, labels in snapshot.counters
        if name == PODCAST_DISCOVERY_REQUESTS_TOTAL
    ]
    assert all(
        {key for key, _value in labels} == {"provider", "operation", "outcome"}
        for labels in request_labels
    )
    assert all(
        "private" not in repr(labels) and "rss" not in repr(labels)
        for labels in request_labels
    )
    assert any(
        name == PODCAST_DISCOVERY_AUTH_FAILURES_TOTAL for name, _ in snapshot.counters
    )
    assert any(
        name == PODCAST_DISCOVERY_RATE_LIMITED_TOTAL for name, _ in snapshot.counters
    )
    assert any(name == PODCAST_DISCOVERY_CACHE_TOTAL for name, _ in snapshot.counters)

    duration_key = next(
        key
        for key in snapshot.observations
        if key[0] == PODCAST_DISCOVERY_DURATION_SECONDS
    )
    result_key = next(
        key
        for key in snapshot.observations
        if key[0] == PODCAST_DISCOVERY_RESULTS_COUNT
    )
    assert snapshot.observations[duration_key].maximum == 0
    assert snapshot.observations[result_key].maximum == 0


def test_discovery_metrics_reset_removes_previous_observations():
    sink = InMemoryPodcastDiscoveryMetricSink()
    metrics = PodcastDiscoveryMetrics(sink)
    metrics.record_request(
        provider="apple",
        operation="search",
        outcome="success",
        duration_seconds=0.1,
        result_count=2,
    )
    assert sink.snapshot().counters

    sink.reset()

    snapshot = sink.snapshot()
    assert snapshot.counters == {}
    assert snapshot.observations == {}
