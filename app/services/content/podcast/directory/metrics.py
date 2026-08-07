from __future__ import annotations

import threading
from collections import defaultdict
from dataclasses import dataclass
from typing import Mapping, Protocol


PODCAST_DIRECTORY_REQUESTS_TOTAL = "podcast_directory_requests_total"
PODCAST_DIRECTORY_DURATION_SECONDS = "podcast_directory_duration_seconds"
PODCAST_DIRECTORY_RESULTS_COUNT = "podcast_directory_results_count"
PODCAST_DIRECTORY_CACHE_TOTAL = "podcast_directory_cache_total"
PODCAST_DIRECTORY_FALLBACK_TOTAL = "podcast_directory_fallback_total"
PODCAST_DIRECTORY_AUTH_FAILURES_TOTAL = "podcast_directory_auth_failures_total"
PODCAST_DIRECTORY_RATE_LIMITED_TOTAL = "podcast_directory_rate_limited_total"


MetricLabels = Mapping[str, str]


class PodcastDirectoryMetricSink(Protocol):
    def increment(
        self,
        name: str,
        labels: MetricLabels,
        value: float = 1.0,
    ) -> None: ...

    def observe(
        self,
        name: str,
        labels: MetricLabels,
        value: float,
    ) -> None: ...


@dataclass(frozen=True, slots=True)
class MetricObservationSummary:
    count: int
    total: float
    maximum: float


@dataclass(frozen=True, slots=True)
class PodcastDirectoryMetricsSnapshot:
    counters: dict[tuple[str, tuple[tuple[str, str], ...]], float]
    observations: dict[
        tuple[str, tuple[tuple[str, str], ...]],
        MetricObservationSummary,
    ]


class InMemoryPodcastDirectoryMetricSink:
    """Small process-local sink behind the directory metrics seam.

    The project does not currently expose a process-wide Prometheus registry.
    Keeping instrumentation behind this sink makes the metric contract usable
    in diagnostics and tests now, while allowing a Prometheus/OpenTelemetry
    adapter later without coupling provider code to one exporter.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._counters: defaultdict[tuple[str, tuple[tuple[str, str], ...]], float] = (
            defaultdict(float)
        )
        self._observation_count: defaultdict[
            tuple[str, tuple[tuple[str, str], ...]], int
        ] = defaultdict(int)
        self._observation_total: defaultdict[
            tuple[str, tuple[tuple[str, str], ...]], float
        ] = defaultdict(float)
        self._observation_maximum: defaultdict[
            tuple[str, tuple[tuple[str, str], ...]], float
        ] = defaultdict(float)

    @staticmethod
    def _key(
        name: str,
        labels: MetricLabels,
    ) -> tuple[str, tuple[tuple[str, str], ...]]:
        return name, tuple(
            sorted((str(key), str(value)) for key, value in labels.items())
        )

    def increment(
        self,
        name: str,
        labels: MetricLabels,
        value: float = 1.0,
    ) -> None:
        key = self._key(name, labels)
        with self._lock:
            self._counters[key] += float(value)

    def observe(
        self,
        name: str,
        labels: MetricLabels,
        value: float,
    ) -> None:
        key = self._key(name, labels)
        normalized = max(float(value), 0.0)
        with self._lock:
            self._observation_count[key] += 1
            self._observation_total[key] += normalized
            self._observation_maximum[key] = max(
                self._observation_maximum[key],
                normalized,
            )

    def snapshot(self) -> PodcastDirectoryMetricsSnapshot:
        with self._lock:
            counters = dict(self._counters)
            observations = {
                key: MetricObservationSummary(
                    count=count,
                    total=self._observation_total[key],
                    maximum=self._observation_maximum[key],
                )
                for key, count in self._observation_count.items()
            }
        return PodcastDirectoryMetricsSnapshot(
            counters=counters,
            observations=observations,
        )

    def reset(self) -> None:
        with self._lock:
            self._counters.clear()
            self._observation_count.clear()
            self._observation_total.clear()
            self._observation_maximum.clear()


class PodcastDirectoryMetrics:
    """Bounded-label instrumentation facade.

    Search terms, RSS URLs, user IDs, and upstream response text are not
    accepted by any method, so high-cardinality or private values cannot become
    metric labels accidentally.
    """

    def __init__(self, sink: PodcastDirectoryMetricSink) -> None:
        self._sink = sink

    def record_request(
        self,
        *,
        provider: str,
        operation: str,
        outcome: str,
        duration_seconds: float,
        result_count: int | None = None,
    ) -> None:
        request_labels = {
            "provider": provider,
            "operation": operation,
            "outcome": outcome,
        }
        self._sink.increment(PODCAST_DIRECTORY_REQUESTS_TOTAL, request_labels)
        self._sink.observe(
            PODCAST_DIRECTORY_DURATION_SECONDS,
            {"provider": provider, "operation": operation},
            duration_seconds,
        )
        if result_count is not None:
            self._sink.observe(
                PODCAST_DIRECTORY_RESULTS_COUNT,
                {"provider": provider, "operation": operation},
                max(int(result_count), 0),
            )
        if outcome == "directory_authentication_failed":
            self._sink.increment(
                PODCAST_DIRECTORY_AUTH_FAILURES_TOTAL,
                {"reason": outcome},
            )
        if outcome == "directory_rate_limited":
            self._sink.increment(
                PODCAST_DIRECTORY_RATE_LIMITED_TOTAL,
                {"provider": provider},
            )

    def record_cache(self, *, provider: str, hit: bool) -> None:
        self._sink.increment(
            PODCAST_DIRECTORY_CACHE_TOTAL,
            {"provider": provider, "hit": "true" if hit else "false"},
        )

    def record_fallback(
        self,
        *,
        from_provider: str,
        to_provider: str,
        reason: str,
    ) -> None:
        self._sink.increment(
            PODCAST_DIRECTORY_FALLBACK_TOTAL,
            {
                "from": from_provider,
                "to": to_provider,
                "reason": reason,
            },
        )


podcast_directory_metric_sink = InMemoryPodcastDirectoryMetricSink()
podcast_directory_metrics = PodcastDirectoryMetrics(podcast_directory_metric_sink)
