from __future__ import annotations

import threading

import pytest

from app.services.core.runtime_metrics import RuntimeMetrics


def test_runtime_metrics_snapshot_tracks_pool_and_bounded_work() -> None:
    metrics = RuntimeMetrics()

    metrics.update_pool_state(
        checked_out=2,
        checked_in=3,
        overflow=1,
        capacity=5,
    )
    metrics.record_connection_hold(0.25)
    metrics.record_checkout_timeout()
    metrics.record_checkout_wait(0.02)
    metrics.collocation_wait_started()
    metrics.collocation_wait_finished(0.03)
    metrics.collocation_active_started()
    metrics.collocation_active_finished(0.4)
    metrics.record_collocation_rejected()
    metrics.record_collocation_cancelled()
    metrics.record_collocation_queue_timeout()

    snapshot = metrics.snapshot()

    assert snapshot.pool_checked_out == 2
    assert snapshot.pool_checked_in == 3
    assert snapshot.pool_overflow == 1
    assert snapshot.pool_capacity == 5
    assert snapshot.connection_hold_observations == 1
    assert snapshot.connection_hold_max_ms == pytest.approx(250)
    assert snapshot.checkout_timeout_count == 1
    assert snapshot.checkout_wait_observations == 1
    assert snapshot.checkout_wait_max_ms == pytest.approx(20)
    assert snapshot.collocation_active == 0
    assert snapshot.collocation_queued == 0
    assert snapshot.collocation_rejected == 1
    assert snapshot.collocation_cancelled == 1
    assert snapshot.collocation_queue_timeouts == 1
    assert snapshot.collocation_queue_wait_observations == 1
    assert snapshot.collocation_queue_wait_max_ms == pytest.approx(30)
    assert snapshot.collocation_provider_observations == 1
    assert snapshot.collocation_provider_max_ms == pytest.approx(400)


def test_runtime_metrics_updates_are_thread_safe() -> None:
    metrics = RuntimeMetrics()

    def record() -> None:
        for _ in range(100):
            metrics.record_checkout_timeout()
            metrics.record_collocation_rejected()

    threads = [threading.Thread(target=record) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    snapshot = metrics.snapshot()
    assert snapshot.checkout_timeout_count == 400
    assert snapshot.collocation_rejected == 400
