from datetime import datetime

import pytest

from app.database import performance


class _ExecResult:
    def __init__(self, first=None, rows=None):
        self._first = first
        self._rows = rows or []

    def first(self):
        return self._first

    def __iter__(self):
        return iter(self._rows)


class _CaptureSession:
    def __init__(self, result):
        self.result = result
        self.statement = None

    async def execute(self, stmt):
        self.statement = stmt
        return self.result


class _FakeSession:
    def __init__(self, results=None):
        self._results = list(results or [])

    async def execute(self, _stmt):
        return self._results.pop(0)


@pytest.mark.asyncio
async def test_get_performance_data_uses_v2_delta_and_v1_fallback_sources():
    # sentence_ms, sentence_words, sentence_articles, reading_s, reading_words,
    # reading_active_days, reading_articles, voice_s, review_ms, podcast_s
    result = _ExecResult(first=(0, 0, 0, 0, 0, 0, 0, 0, 0, 130))
    session = _CaptureSession(result)

    out = await performance.get_performance_data(days=30, user_id="u1", db=session)
    assert out["study_time"]["breakdown"]["podcast"] == 130

    compiled_sql = str(session.statement)
    assert "podcast_listening_deltas" in compiled_sql
    assert "tracking_version" in compiled_sql
    assert "total_active_seconds" in compiled_sql
    assert "delta_seconds" in compiled_sql


@pytest.mark.asyncio
async def test_get_daily_study_time_merges_v1_and_v2_podcast_days():
    d1 = datetime(2026, 1, 1, 12, 0, 0)
    d2 = datetime(2026, 1, 2, 8, 0, 0)

    session = _FakeSession(
        results=[
            _ExecResult(rows=[]),  # sentence days
            _ExecResult(rows=[]),  # reading days
            _ExecResult(rows=[]),  # visual reading days
            _ExecResult(rows=[]),  # voice days
            _ExecResult(rows=[]),  # review days
            _ExecResult(rows=[(d1, 100)]),  # podcast v1
            _ExecResult(rows=[(d1, 20), (d2, 10)]),  # podcast v2
            _ExecResult(rows=[]),  # podcast channels
        ]
    )

    out = await performance.get_daily_study_time(
        days=30,
        user_id="u1",
        timezone="UTC",
        db=session,
    )

    daily = {row["date"]: row for row in out["daily"]}
    assert daily["2026-01-01"]["podcast"] == 120
    assert daily["2026-01-02"]["podcast"] == 10
