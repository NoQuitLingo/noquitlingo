from __future__ import annotations

from datetime import datetime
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


def _rs(**kwargs):
    base = {
        "user_id": "u1",
        "source_type": "epub",
        "source_id": "book:1",
        "article_title": "t",
        "total_word_count": 300,
        "total_sentences": 30,
        "max_sentence_reached": 9,
        "total_active_seconds": 180,
        "total_idle_seconds": 5,
        "word_click_count": 2,
        "scroll_jump_count": 1,
        "validated_word_count": 0,
        "reading_quality": None,
        "ended_at": None,
    }
    base.update(kwargs)
    return reading_db.ReadingSession(**base)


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
async def test_start_reading_session_success_and_failure():
    session = _FakeSession()
    sid = await reading_db.start_reading_session(
        user_id="u1",
        source_type="epub",
        source_id="book:1",
        article_title="title",
        total_word_count=120,
        total_sentences=12,
        db=session,
    )
    assert sid == 99
    assert session.commits == 1
    assert session.refreshes == 1
    assert session.added

    class _BadSession(_FakeSession):
        async def commit(self):
            raise RuntimeError("commit failed")

    bad = _BadSession()
    failed = await reading_db.start_reading_session(
        user_id="u1",
        source_type="epub",
        source_id="book:1",
        article_title="title",
        total_word_count=120,
        total_sentences=12,
        db=bad,
    )
    assert failed is None
    assert bad.rollbacks == 1


@pytest.mark.asyncio
async def test_update_and_increment_session_paths():
    missing = _FakeSession(results=[_ExecResult(scalar=None)])
    ok = await reading_db.update_reading_session(1, "u1", 5, 10, 1, 0, db=missing)
    assert ok is False

    rs = _rs(max_sentence_reached=3)
    found = _FakeSession(results=[_ExecResult(scalar=rs)])
    updated = await reading_db.update_reading_session(1, "u1", 6, 22, 3, 2, db=found)
    assert updated is True
    assert rs.max_sentence_reached == 6
    assert rs.total_active_seconds == 22
    assert rs.scroll_jump_count == 2
    assert isinstance(rs.last_active_at, datetime)

    click_missing = _FakeSession(results=[_ExecResult(scalar=None)])
    assert await reading_db.increment_word_click(1, "u1", db=click_missing) is False

    rs_click = _rs(word_click_count=4)
    click_found = _FakeSession(results=[_ExecResult(scalar=rs_click)])
    assert await reading_db.increment_word_click(1, "u1", db=click_found) is True
    assert rs_click.word_click_count == 5


def test_calculate_reading_quality_branches():
    skimmed, skimmed_words = reading_db.calculate_reading_quality(
        _rs(total_sentences=0)
    )
    assert skimmed == "skimmed"
    assert skimmed_words == 0

    high, high_words = reading_db.calculate_reading_quality(
        _rs(
            total_sentences=20,
            total_word_count=200,
            max_sentence_reached=9,
            total_active_seconds=90,
            scroll_jump_count=1,
            word_click_count=1,
        )
    )
    assert high == "high"
    assert high_words > 0

    medium, _ = reading_db.calculate_reading_quality(
        _rs(
            total_sentences=20,
            total_word_count=200,
            max_sentence_reached=9,
            total_active_seconds=40,
            scroll_jump_count=2,
            word_click_count=0,
        )
    )
    assert medium == "medium"

    low, _ = reading_db.calculate_reading_quality(
        _rs(
            total_sentences=20,
            total_word_count=200,
            max_sentence_reached=9,
            total_active_seconds=5,
            scroll_jump_count=0,
            word_click_count=0,
        )
    )
    assert low == "low"


@pytest.mark.asyncio
async def test_end_reading_session_and_stats_v2_paths(monkeypatch):
    not_found = _FakeSession(results=[_ExecResult(scalar=None)])
    miss = await reading_db.end_reading_session(1, "u1", db=not_found)
    assert miss["success"] is False

    rs = _rs(max_sentence_reached=3, total_active_seconds=12)
    found = _FakeSession(results=[_ExecResult(scalar=rs)])
    done = await reading_db.end_reading_session(
        1,
        "u1",
        final_data={"max_sentence_reached": 7, "total_active_seconds": 33},
        db=found,
    )
    assert done["success"] is True
    assert done["sentences_reached"] == 8
    assert rs.ended_at is not None

    validated = _FakeSession(
        results=[
            _ExecResult(first=(120, 3, 2)),
            _ExecResult(),
        ]
    )
    validated._results[1].all = lambda: [("high", 2), ("low", 1)]
    stats = await reading_db.get_reading_stats_v2("u1", db=validated)
    assert stats["data_source"] == "validated"
    assert stats["avg_words_per_session"] == 40
    assert stats["quality_breakdown"]["high"] == 2

    async def _legacy(*, user_id, db):
        assert user_id == "u1"
        assert db is fallback
        return {
            "total_words_read": 9,
            "articles_count": 1,
            "sessions_count": 1,
            "avg_words_per_session": 9,
        }

    fallback = _FakeSession(results=[_ExecResult(first=(0, 0, 0))])
    monkeypatch.setattr(reading_db, "get_reading_stats", _legacy)
    legacy_stats = await reading_db.get_reading_stats_v2("u1", db=fallback)
    assert legacy_stats["data_source"] == "legacy"

    error_stats = await reading_db.get_reading_stats_v2(
        "u1", db=_FakeSession(execute_error=RuntimeError("x"))
    )
    assert error_stats["data_source"] == "error"
