import asyncio
import logging

import pytest

from app.services.core import runtime_diagnostics
from app.services.core.runtime_diagnostics import (
    ProcessMemorySnapshot,
    capture_process_memory_snapshot,
)
from app.services.core.runtime_metrics import RuntimeMetrics


def test_capture_process_memory_snapshot_reads_linux_proc_files(tmp_path):
    proc_dir = tmp_path / "self"
    proc_dir.mkdir()
    (proc_dir / "status").write_text(
        "\n".join(
            [
                "Name:\tuvicorn",
                "VmHWM:\t1200 kB",
                "VmRSS:\t900 kB",
                "VmData:\t1500 kB",
                "VmSwap:\t400 kB",
            ]
        ),
        encoding="utf-8",
    )
    (proc_dir / "stat").write_text(
        "123 (uvicorn worker) S 1 1 1 0 -1 0 11 0 7 0 0 0 0 0 0 0",
        encoding="utf-8",
    )

    snapshot = capture_process_memory_snapshot(proc_dir)

    assert snapshot.rss_bytes == 900 * 1024
    assert snapshot.high_water_bytes == 1200 * 1024
    assert snapshot.data_bytes == 1500 * 1024
    assert snapshot.swap_bytes == 400 * 1024
    assert snapshot.minor_faults == 11
    assert snapshot.major_faults == 7


def test_capture_process_memory_snapshot_tolerates_missing_proc(tmp_path):
    snapshot = capture_process_memory_snapshot(tmp_path / "missing")

    assert snapshot.rss_bytes is None
    assert snapshot.swap_bytes is None
    assert snapshot.major_faults is None


@pytest.mark.asyncio
async def test_log_runtime_census_includes_memory_and_cache_evidence(
    monkeypatch, caplog
):
    class _Cache:
        async def stats(self):
            return {
                "entries": 2,
                "estimated_bytes": 2 * 1024 * 1024,
                "max_bytes": 64 * 1024 * 1024,
                "expired_evictions": 3,
                "capacity_evictions": 4,
                "oversize_rejections": 1,
                "hits": 8,
                "misses": 2,
                "version_entries": 3,
                "namespaces": {
                    "content:bundle": {
                        "entries": 2,
                        "estimated_bytes": 2 * 1024 * 1024,
                    }
                },
                "largest_entries": [
                    {
                        "namespace": "content:bundle",
                        "estimated_bytes": 2 * 1024 * 1024,
                        "ttl_remaining_seconds": 20,
                    }
                ],
            }

    class _Swr:
        async def stats(self):
            return {
                "entries": 1,
                "estimated_bytes": 1024 * 1024,
                "max_bytes": 32 * 1024 * 1024,
                "refresh_tasks": 1,
                "expired_evictions": 1,
                "capacity_evictions": 2,
                "oversize_rejections": 0,
                "hits": 4,
                "misses": 1,
                "namespaces": {},
                "largest_entries": [],
            }

    monkeypatch.setattr(
        runtime_diagnostics,
        "capture_process_memory_snapshot",
        lambda: ProcessMemorySnapshot(
            rss_bytes=100 * 1024 * 1024,
            high_water_bytes=200 * 1024 * 1024,
            data_bytes=150 * 1024 * 1024,
            swap_bytes=50 * 1024 * 1024,
            minor_faults=10,
            major_faults=5,
        ),
    )
    metrics = RuntimeMetrics()
    metrics.update_pool_state(
        checked_out=2,
        checked_in=3,
        overflow=1,
        capacity=5,
    )
    metrics.record_connection_hold(0.25)
    metrics.collocation_wait_started()
    metrics.collocation_active_started()
    monkeypatch.setattr(runtime_diagnostics, "runtime_metrics", metrics)
    caplog.set_level(logging.INFO, logger="app.runtime_diagnostics")

    await runtime_diagnostics.log_runtime_census(_Cache(), _Swr())

    assert "rss_mb=100.0" in caplog.text
    assert "swap_mb=50.0" in caplog.text
    assert "major_faults=5" in caplog.text
    assert "cache_entries=2" in caplog.text
    assert "cache_mb=2.00/64.00" in caplog.text
    assert "cache_expired_evictions=3" in caplog.text
    assert "cache_capacity_evictions=4" in caplog.text
    assert "cache_namespaces=content:bundle:2/2097152B" in caplog.text
    assert "swr_entries=1" in caplog.text
    assert "pool_checked_out=2" in caplog.text
    assert "pool_capacity=5" in caplog.text
    assert "db_hold_max_ms=250.0" in caplog.text
    assert "collocation_active=1" in caplog.text
    assert "collocation_queued=1" in caplog.text


@pytest.mark.asyncio
async def test_event_loop_lag_monitor_logs_page_fault_delta(monkeypatch, caplog):
    class _Loop:
        def __init__(self):
            self._times = iter([10.0, 12.0])

        def time(self):
            return next(self._times)

    class _Cache:
        async def stats(self):
            return {"entries": 2, "estimated_bytes": 2 * 1024 * 1024}

    snapshots = iter(
        [
            ProcessMemorySnapshot(minor_faults=10, major_faults=5),
            ProcessMemorySnapshot(
                rss_bytes=100 * 1024 * 1024,
                swap_bytes=50 * 1024 * 1024,
                minor_faults=16,
                major_faults=8,
            ),
        ]
    )
    sleep_calls = 0

    async def _sleep(_seconds):
        nonlocal sleep_calls
        sleep_calls += 1
        if sleep_calls > 1:
            raise asyncio.CancelledError

    monkeypatch.setattr(runtime_diagnostics.asyncio, "get_running_loop", _Loop)
    monkeypatch.setattr(runtime_diagnostics.asyncio, "sleep", _sleep)
    monkeypatch.setattr(
        runtime_diagnostics,
        "capture_process_memory_snapshot",
        lambda: next(snapshots),
    )
    caplog.set_level(logging.WARNING, logger="app.runtime_diagnostics")

    with pytest.raises(asyncio.CancelledError):
        await runtime_diagnostics.run_event_loop_lag_monitor(
            _Cache(),
            _Cache(),
            check_interval_seconds=1,
            warning_threshold_ms=500,
        )

    assert "lag_ms=1000.0" in caplog.text
    assert "minor_fault_delta=6" in caplog.text
    assert "major_fault_delta=3" in caplog.text
    assert "swap_mb=50.0" in caplog.text
