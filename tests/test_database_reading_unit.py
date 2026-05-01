from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.database import reading as reading_db


class _ScalarList:
    def __init__(self, values):
        self._values = values

    def all(self):
        return self._values


class _ExecResult:
    def __init__(self, *, scalars_all=None, scalar=None, first=None):
        self._scalars_all = scalars_all
        self._scalar = scalar
        self._first = first

    def scalars(self):
        return _ScalarList(self._scalars_all or [])

    def scalar(self):
        return self._scalar

    def scalar_one_or_none(self):
        return self._scalar

    def first(self):
        return self._first


class _FakeSession:
    def __init__(self, results=None, execute_error=None):
        self._results = list(results or [])
        self._execute_error = execute_error
        self.added = []
        self.commits = 0
        self.rollbacks = 0
        self.refreshes = 0

    async def execute(self, _stmt):
        if self._execute_error:
            raise self._execute_error
        if not self._results:
            raise AssertionError("No execute result queued")
        return self._results.pop(0)

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        self.rollbacks += 1

    async def refresh(self, obj):
        self.refreshes += 1
        if getattr(obj, "id", None) is None:
            obj.id = 99


@pytest.mark.asyncio
async def test_get_reading_stats_success_and_error():
    logs = [
        SimpleNamespace(context_sentence="one two three"),
        SimpleNamespace(context_sentence="a b"),
        SimpleNamespace(context_sentence=None),
    ]
    session = _FakeSession(
        results=[
            _ExecResult(scalars_all=logs),
            _ExecResult(scalar=2),
            _ExecResult(scalar=2),
        ]
    )

    stats = await reading_db.get_reading_stats("u1", db=session)
    assert stats == {
        "total_words_read": 5,
        "articles_count": 2,
        "sessions_count": 2,
        "avg_words_per_session": 2,
    }

    err_session = _FakeSession(execute_error=RuntimeError("boom"))
    err_stats = await reading_db.get_reading_stats("u1", db=err_session)
    assert err_stats["total_words_read"] == 0
    assert err_stats["sessions_count"] == 0


@pytest.mark.asyncio
async def test_reading_stats_v2_uses_content_activity_and_progress():
    content_activity = _FakeSession(
        results=[
            _ExecResult(first=(120, 3, 2)),
            _ExecResult(scalar=4),
        ]
    )
    stats = await reading_db.get_reading_stats_v2("u1", db=content_activity)
    assert stats["data_source"] == "content_activity"
    assert stats["total_active_seconds"] == 120
    assert stats["sessions_count"] == 3
    assert stats["articles_count"] == 2
    assert stats["progress_units"] == 4

    error_stats = await reading_db.get_reading_stats_v2(
        "u1", db=_FakeSession(execute_error=RuntimeError("x"))
    )
    assert error_stats["data_source"] == "error"


def test_reading_database_does_not_export_legacy_session_write_helpers():
    legacy_helpers = [
        "start_reading_session",
        "update_reading_session",
        "increment_word_click",
        "calculate_reading_quality",
        "end_reading_session",
    ]

    for helper in legacy_helpers:
        assert not hasattr(reading_db, helper)
