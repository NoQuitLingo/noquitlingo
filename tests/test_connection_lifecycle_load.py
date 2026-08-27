from argparse import Namespace

import pytest

from app.services.core.runtime_metrics import runtime_metrics
from scripts.connection_lifecycle_load import (
    RequestSample,
    _run_load,
    build_report,
    percentile,
    report_meets_budgets,
)


def test_capacity_report_percentiles_and_budgets():
    assert percentile([40, 10, 30, 20], 0.95) == 40
    samples = [
        RequestSample(kind="core", status=200, elapsed_ms=100),
        RequestSample(kind="core", status=200, elapsed_ms=200),
        RequestSample(kind="slow", status=429, elapsed_ms=20),
    ]

    report = build_report(
        samples,
        users=5,
        duration_seconds=10,
        provider_delay_seconds=5,
    )

    assert report["core_p95_ms"] == 200
    assert report["queue_full_max_ms"] == 20
    assert report_meets_budgets(report) is True

    failed = dict(report)
    failed["core_p95_ms"] = 500
    assert report_meets_budgets(failed) is False


@pytest.mark.asyncio
async def test_safe_in_process_capacity_mode_uses_fake_provider():
    checkout_timeouts_before = runtime_metrics.snapshot().checkout_timeout_count
    report = await _run_load(
        Namespace(
            access_token_env="LUMORA_LOAD_ACCESS_TOKEN",
            allow_external_provider_work=False,
            base_url="",
            core_path=["/api/auth/me"],
            duration_seconds=0.4,
            pool_size=1,
            provider_delay_seconds=0.1,
            users=2,
        )
    )

    assert report["core_requests"] > 0
    assert report["slow_requests"] > 0
    assert report["status_counts"].get("500", 0) == 0
    assert (
        report["runtime_metrics"]["checkout_timeout_count"] == checkout_timeouts_before
    )
    assert report["runtime_metrics_scope"] == "process_default_engine_and_admission"
    assert report["harness_environment"]["configured_capacity"] == 1
    assert report["harness_environment"]["max_checked_out"] <= 1
    assert report["status_counts"].get("499", 0) == 0


@pytest.mark.asyncio
async def test_capacity_harness_drains_in_flight_requests_before_cleanup():
    report = await _run_load(
        Namespace(
            access_token_env="LUMORA_LOAD_ACCESS_TOKEN",
            allow_external_provider_work=False,
            base_url="",
            core_path=["/api/auth/me"],
            duration_seconds=0.05,
            pool_size=1,
            provider_delay_seconds=0.2,
            users=1,
        )
    )

    assert report["slow_requests"] > 0
    assert report["status_counts"].get("499", 0) == 0
