import asyncio
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.services.core.runtime_metrics import runtime_metrics


logger = logging.getLogger("app.runtime_diagnostics")
_RUNTIME_CENSUS_INTERVAL_SECONDS = 5 * 60
_EVENT_LOOP_LAG_CHECK_INTERVAL_SECONDS = 1.0
_EVENT_LOOP_LAG_WARNING_MS = 500.0


@dataclass(frozen=True)
class ProcessMemorySnapshot:
    rss_bytes: int | None = None
    high_water_bytes: int | None = None
    data_bytes: int | None = None
    swap_bytes: int | None = None
    minor_faults: int | None = None
    major_faults: int | None = None


def capture_process_memory_snapshot(
    proc_dir: Path = Path("/proc/self"),
) -> ProcessMemorySnapshot:
    status_values: dict[str, int] = {}
    try:
        for line in (proc_dir / "status").read_text(encoding="utf-8").splitlines():
            key, separator, raw_value = line.partition(":")
            if not separator or key not in {"VmRSS", "VmHWM", "VmData", "VmSwap"}:
                continue
            value_parts = raw_value.strip().split()
            if value_parts:
                status_values[key] = int(value_parts[0]) * 1024
    except (OSError, ValueError):
        pass

    minor_faults = None
    major_faults = None
    try:
        stat_text = (proc_dir / "stat").read_text(encoding="utf-8").strip()
        fields_after_name = stat_text[stat_text.rfind(")") + 1 :].split()
        minor_faults = int(fields_after_name[7])
        major_faults = int(fields_after_name[9])
    except (OSError, ValueError, IndexError):
        pass

    return ProcessMemorySnapshot(
        rss_bytes=status_values.get("VmRSS"),
        high_water_bytes=status_values.get("VmHWM"),
        data_bytes=status_values.get("VmData"),
        swap_bytes=status_values.get("VmSwap"),
        minor_faults=minor_faults,
        major_faults=major_faults,
    )


def _format_megabytes(value: int | None) -> str:
    if value is None:
        return "unknown"
    return f"{value / (1024 * 1024):.1f}"


def _format_namespaces(stats: dict[str, Any]) -> str:
    namespaces = stats.get("namespaces") or {}
    ordered = sorted(
        namespaces.items(),
        key=lambda item: int(item[1].get("estimated_bytes", 0)),
        reverse=True,
    )
    return (
        ",".join(
            f"{name}:{values.get('entries', 0)}/{int(values.get('estimated_bytes', 0))}B"
            for name, values in ordered[:5]
        )
        or "none"
    )


def _format_largest_entries(stats: dict[str, Any]) -> str:
    entries = stats.get("largest_entries") or []
    return (
        ",".join(
            f"{entry.get('namespace', 'unknown')}:{int(entry.get('estimated_bytes', 0))}B/ttl{int(entry.get('ttl_remaining_seconds', 0))}s"
            for entry in entries[:3]
        )
        or "none"
    )


async def log_runtime_census(cache, swr, *, reason: str = "periodic") -> None:
    try:
        from app.core.db import refresh_runtime_pool_metrics

        refresh_runtime_pool_metrics()
    except Exception:
        logger.debug("Failed to refresh runtime pool metrics", exc_info=True)

    memory = capture_process_memory_snapshot()
    cache_stats, swr_stats = await asyncio.gather(cache.stats(), swr.stats())
    resources = runtime_metrics.snapshot()
    logger.info(
        "Runtime census: reason=%s rss_mb=%s hwm_mb=%s data_mb=%s swap_mb=%s "
        "minor_faults=%s major_faults=%s cache_entries=%s cache_mb=%.2f/%0.2f "
        "cache_hits=%s cache_misses=%s cache_expired_evictions=%s "
        "cache_capacity_evictions=%s cache_rejections=%s "
        "cache_versions=%s cache_namespaces=%s cache_largest=%s "
        "swr_entries=%s swr_mb=%.2f/%0.2f swr_hits=%s swr_misses=%s "
        "swr_expired_evictions=%s swr_capacity_evictions=%s "
        "swr_rejections=%s swr_refresh_tasks=%s "
        "swr_namespaces=%s swr_largest=%s "
        "pool_checked_out=%s pool_checked_in=%s pool_overflow=%s pool_capacity=%s "
        "db_hold_observations=%s db_hold_max_ms=%.1f "
        "db_checkout_timeouts=%s db_checkout_wait_observations=%s "
        "db_checkout_wait_max_ms=%.1f collocation_active=%s "
        "collocation_queued=%s collocation_rejected=%s "
        "collocation_cancelled=%s collocation_queue_timeouts=%s "
        "collocation_queue_wait_observations=%s "
        "collocation_queue_wait_max_ms=%.1f "
        "collocation_provider_observations=%s collocation_provider_max_ms=%.1f",
        reason,
        _format_megabytes(memory.rss_bytes),
        _format_megabytes(memory.high_water_bytes),
        _format_megabytes(memory.data_bytes),
        _format_megabytes(memory.swap_bytes),
        memory.minor_faults,
        memory.major_faults,
        cache_stats["entries"],
        cache_stats["estimated_bytes"] / (1024 * 1024),
        cache_stats["max_bytes"] / (1024 * 1024),
        cache_stats["hits"],
        cache_stats["misses"],
        cache_stats["expired_evictions"],
        cache_stats["capacity_evictions"],
        cache_stats["oversize_rejections"],
        cache_stats.get("version_entries", 0),
        _format_namespaces(cache_stats),
        _format_largest_entries(cache_stats),
        swr_stats["entries"],
        swr_stats["estimated_bytes"] / (1024 * 1024),
        swr_stats["max_bytes"] / (1024 * 1024),
        swr_stats["hits"],
        swr_stats["misses"],
        swr_stats["expired_evictions"],
        swr_stats["capacity_evictions"],
        swr_stats["oversize_rejections"],
        swr_stats["refresh_tasks"],
        _format_namespaces(swr_stats),
        _format_largest_entries(swr_stats),
        resources.pool_checked_out,
        resources.pool_checked_in,
        resources.pool_overflow,
        resources.pool_capacity,
        resources.connection_hold_observations,
        resources.connection_hold_max_ms,
        resources.checkout_timeout_count,
        resources.checkout_wait_observations,
        resources.checkout_wait_max_ms,
        resources.collocation_active,
        resources.collocation_queued,
        resources.collocation_rejected,
        resources.collocation_cancelled,
        resources.collocation_queue_timeouts,
        resources.collocation_queue_wait_observations,
        resources.collocation_queue_wait_max_ms,
        resources.collocation_provider_observations,
        resources.collocation_provider_max_ms,
    )


async def run_runtime_census_periodically(
    cache,
    swr,
    *,
    interval_seconds: int = _RUNTIME_CENSUS_INTERVAL_SECONDS,
) -> None:
    interval = max(int(interval_seconds), 1)
    while True:
        try:
            await log_runtime_census(cache, swr)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Runtime census failed: %s", exc)
        await asyncio.sleep(interval)


async def run_event_loop_lag_monitor(
    cache,
    swr,
    *,
    check_interval_seconds: float = _EVENT_LOOP_LAG_CHECK_INTERVAL_SECONDS,
    warning_threshold_ms: float = _EVENT_LOOP_LAG_WARNING_MS,
) -> None:
    interval = max(float(check_interval_seconds), 0.1)
    threshold_ms = max(float(warning_threshold_ms), 1.0)
    loop = asyncio.get_running_loop()
    previous_memory = capture_process_memory_snapshot()
    expected = loop.time() + interval

    while True:
        await asyncio.sleep(interval)
        observed = loop.time()
        lag_ms = max((observed - expected) * 1000, 0.0)
        expected = observed + interval
        current_memory = capture_process_memory_snapshot()

        if lag_ms >= threshold_ms:
            cache_stats, swr_stats = await asyncio.gather(cache.stats(), swr.stats())
            minor_delta = (
                current_memory.minor_faults - previous_memory.minor_faults
                if current_memory.minor_faults is not None
                and previous_memory.minor_faults is not None
                else None
            )
            major_delta = (
                current_memory.major_faults - previous_memory.major_faults
                if current_memory.major_faults is not None
                and previous_memory.major_faults is not None
                else None
            )
            logger.warning(
                "Event loop lag: lag_ms=%.1f threshold_ms=%.1f rss_mb=%s swap_mb=%s "
                "minor_fault_delta=%s major_fault_delta=%s cache_entries=%s cache_mb=%.2f "
                "swr_entries=%s swr_mb=%.2f",
                lag_ms,
                threshold_ms,
                _format_megabytes(current_memory.rss_bytes),
                _format_megabytes(current_memory.swap_bytes),
                minor_delta,
                major_delta,
                cache_stats["entries"],
                cache_stats["estimated_bytes"] / (1024 * 1024),
                swr_stats["entries"],
                swr_stats["estimated_bytes"] / (1024 * 1024),
            )

        previous_memory = current_memory
