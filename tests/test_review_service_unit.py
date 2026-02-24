from __future__ import annotations

from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from app.services.learning import review_service


class _ScalarList:
    def __init__(self, values):
        self._values = values

    def all(self):
        return self._values


class _ExecResult:
    def __init__(self, *, scalar=None, scalars_all=None, all_rows=None, one_row=None):
        self._scalar = scalar
        self._scalars_all = scalars_all or []
        self._all_rows = all_rows or []
        self._one_row = one_row

    def scalar(self):
        return self._scalar

    def scalars(self):
        return _ScalarList(self._scalars_all)

    def all(self):
        return self._all_rows

    def one(self):
        return self._one_row


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)

    async def execute(self, _stmt):
        if not self._results:
            raise AssertionError("No queued result")
        return self._results.pop(0)


def test_calculate_sm2_and_retention_helpers():
    failed = review_service.calculate_sm2(1, 2.5, 10.0, 3)
    assert failed["new_repetition"] == 0
    assert failed["new_interval"] == 1.0
    assert failed["new_ef"] == 2.5

    success = review_service.calculate_sm2(5, 2.5, 6.0, 2)
    assert success["new_repetition"] == 3
    assert success["new_interval"] == 15.6
    assert success["new_ef"] == 2.6

    assert review_service.calculate_theoretical_retention(0) == pytest.approx(1.0)
    assert review_service.calculate_theoretical_retention(
        10, stability=10.0
    ) == pytest.approx(0.367879, rel=1e-3)


@pytest.mark.asyncio
async def test_build_review_schedule_debug_groups_by_date():
    now = datetime.utcnow()
    item1 = SimpleNamespace(
        id=1,
        sentence_text="A",
        next_review_at=now,
        easiness_factor=2.4,
        interval_days=1.0,
        repetition=1,
    )
    item2 = SimpleNamespace(
        id=2,
        sentence_text="B",
        next_review_at=now + timedelta(days=1),
        easiness_factor=2.5,
        interval_days=6.0,
        repetition=2,
    )
    log2 = SimpleNamespace(
        review_item_id=2,
        reviewed_at=now - timedelta(hours=2),
        quality=5,
        duration_ms=500,
        interval_at_review=6.0,
    )
    log1 = SimpleNamespace(
        review_item_id=1,
        reviewed_at=now - timedelta(hours=1),
        quality=3,
        duration_ms=400,
        interval_at_review=1.0,
    )

    db = _FakeDB(
        [
            _ExecResult(scalars_all=[item1, item2]),
            _ExecResult(scalars_all=[log1, log2]),
        ]
    )

    resp = await review_service.build_review_schedule_debug(db, user_id="u1", days=14)
    assert len(resp.schedule.keys()) == 2
    first_day = item1.next_review_at.strftime("%Y-%m-%d")
    assert resp.schedule[first_day][0].id == 1
    assert resp.schedule[first_day][0].last_review["quality"] == 3


@pytest.mark.asyncio
async def test_build_memory_curve_debug_aggregates_and_truncates_preview():
    long_sentence = "x" * 70
    now = datetime.utcnow()
    log = SimpleNamespace(
        id=9,
        review_item_id=2,
        interval_at_review=6.0,
        quality=5,
        reviewed_at=now,
        duration_ms=321,
    )

    dist_rows = [
        SimpleNamespace(interval_at_review=1, count=2),
        SimpleNamespace(interval_at_review=6, count=3),
        SimpleNamespace(interval_at_review=30, count=1),
        SimpleNamespace(interval_at_review=80, count=4),
    ]

    db = _FakeDB(
        [
            _ExecResult(scalar=10),  # total_logs
            _ExecResult(all_rows=dist_rows),
            _ExecResult(one_row=SimpleNamespace(total=3, success=2)),
            _ExecResult(one_row=SimpleNamespace(total=2, success=1)),
            _ExecResult(one_row=SimpleNamespace(total=1, success=1)),
            _ExecResult(one_row=SimpleNamespace(total=0, success=0)),
            _ExecResult(all_rows=[(log, long_sentence)]),
            _ExecResult(scalar=4.2),
        ]
    )

    resp = await review_service.build_memory_curve_debug(db, user_id="u1", limit=10)
    assert resp.total_logs == 10
    assert resp.interval_distribution["0-3 days"] == 2
    assert resp.interval_distribution["3-10 days"] == 3
    assert resp.interval_distribution["25-60 days"] == 1
    assert resp.interval_distribution["60+ days"] == 4
    assert len(resp.buckets) == 4
    assert resp.buckets[0].retention_rate == 0.67
    assert resp.buckets[-1].retention_rate is None
    assert resp.recent_logs[0].sentence_preview.endswith("...")
    assert resp.summary["avg_quality"] == 4.2
    assert resp.summary["buckets_with_data"] == 3
