from __future__ import annotations

from dataclasses import dataclass
from threading import Lock


@dataclass(frozen=True, slots=True)
class RuntimeMetricsSnapshot:
    pool_checked_out: int | None
    pool_checked_in: int | None
    pool_overflow: int | None
    pool_capacity: int | None
    connection_hold_observations: int
    connection_hold_max_ms: float
    checkout_timeout_count: int
    checkout_wait_observations: int
    checkout_wait_max_ms: float
    collocation_active: int
    collocation_queued: int
    collocation_rejected: int
    collocation_cancelled: int
    collocation_queue_timeouts: int
    collocation_queue_wait_observations: int
    collocation_queue_wait_max_ms: float
    collocation_provider_observations: int
    collocation_provider_max_ms: float


class RuntimeMetrics:
    """Thread-safe, process-local resource counters used by runtime census logs."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._pool_checked_out: int | None = None
        self._pool_checked_in: int | None = None
        self._pool_overflow: int | None = None
        self._pool_capacity: int | None = None
        self._connection_hold_observations = 0
        self._connection_hold_max_ms = 0.0
        self._checkout_timeout_count = 0
        self._checkout_wait_observations = 0
        self._checkout_wait_max_ms = 0.0
        self._collocation_active = 0
        self._collocation_queued = 0
        self._collocation_rejected = 0
        self._collocation_cancelled = 0
        self._collocation_queue_timeouts = 0
        self._collocation_queue_wait_observations = 0
        self._collocation_queue_wait_max_ms = 0.0
        self._collocation_provider_observations = 0
        self._collocation_provider_max_ms = 0.0

    @staticmethod
    def _milliseconds(duration_seconds: float) -> float:
        return max(float(duration_seconds), 0.0) * 1000.0

    def update_pool_state(
        self,
        *,
        checked_out: int | None,
        checked_in: int | None,
        overflow: int | None,
        capacity: int | None,
    ) -> None:
        with self._lock:
            self._pool_checked_out = checked_out
            self._pool_checked_in = checked_in
            self._pool_overflow = overflow
            self._pool_capacity = capacity

    def record_connection_hold(self, duration_seconds: float) -> None:
        duration_ms = self._milliseconds(duration_seconds)
        with self._lock:
            self._connection_hold_observations += 1
            self._connection_hold_max_ms = max(
                self._connection_hold_max_ms, duration_ms
            )

    def record_checkout_timeout(self) -> None:
        with self._lock:
            self._checkout_timeout_count += 1

    def record_checkout_wait(self, duration_seconds: float) -> None:
        duration_ms = self._milliseconds(duration_seconds)
        with self._lock:
            self._checkout_wait_observations += 1
            self._checkout_wait_max_ms = max(self._checkout_wait_max_ms, duration_ms)

    def collocation_wait_started(self) -> None:
        with self._lock:
            self._collocation_queued += 1

    def collocation_wait_finished(self, duration_seconds: float) -> None:
        duration_ms = self._milliseconds(duration_seconds)
        with self._lock:
            self._collocation_queued = max(self._collocation_queued - 1, 0)
            self._collocation_queue_wait_observations += 1
            self._collocation_queue_wait_max_ms = max(
                self._collocation_queue_wait_max_ms, duration_ms
            )

    def collocation_active_started(self) -> None:
        with self._lock:
            self._collocation_active += 1

    def collocation_active_finished(
        self, duration_seconds: float | None = None
    ) -> None:
        with self._lock:
            self._collocation_active = max(self._collocation_active - 1, 0)
            if duration_seconds is not None:
                duration_ms = self._milliseconds(duration_seconds)
                self._collocation_provider_observations += 1
                self._collocation_provider_max_ms = max(
                    self._collocation_provider_max_ms, duration_ms
                )

    def record_collocation_provider_duration(self, duration_seconds: float) -> None:
        duration_ms = self._milliseconds(duration_seconds)
        with self._lock:
            self._collocation_provider_observations += 1
            self._collocation_provider_max_ms = max(
                self._collocation_provider_max_ms, duration_ms
            )

    def record_collocation_rejected(self) -> None:
        with self._lock:
            self._collocation_rejected += 1

    def record_collocation_cancelled(self) -> None:
        with self._lock:
            self._collocation_cancelled += 1

    def record_collocation_queue_timeout(self) -> None:
        with self._lock:
            self._collocation_queue_timeouts += 1

    def snapshot(self) -> RuntimeMetricsSnapshot:
        with self._lock:
            return RuntimeMetricsSnapshot(
                pool_checked_out=self._pool_checked_out,
                pool_checked_in=self._pool_checked_in,
                pool_overflow=self._pool_overflow,
                pool_capacity=self._pool_capacity,
                connection_hold_observations=self._connection_hold_observations,
                connection_hold_max_ms=self._connection_hold_max_ms,
                checkout_timeout_count=self._checkout_timeout_count,
                checkout_wait_observations=self._checkout_wait_observations,
                checkout_wait_max_ms=self._checkout_wait_max_ms,
                collocation_active=self._collocation_active,
                collocation_queued=self._collocation_queued,
                collocation_rejected=self._collocation_rejected,
                collocation_cancelled=self._collocation_cancelled,
                collocation_queue_timeouts=self._collocation_queue_timeouts,
                collocation_queue_wait_observations=(
                    self._collocation_queue_wait_observations
                ),
                collocation_queue_wait_max_ms=self._collocation_queue_wait_max_ms,
                collocation_provider_observations=(
                    self._collocation_provider_observations
                ),
                collocation_provider_max_ms=self._collocation_provider_max_ms,
            )


runtime_metrics = RuntimeMetrics()
