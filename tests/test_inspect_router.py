from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from app.api.routers.ai_tools import inspect as router
from app.models.orm import ReviewItem, VocabLearningLog


class _Parsed:
    def __init__(self, found: bool, payload: dict):
        self.found = found
        self._payload = payload

    def model_dump(self):
        return self._payload


class _ExecResult:
    def __init__(
        self, *, scalar_value=None, scalar_one_or_none_value=None, scalars_values=None
    ):
        self._scalar_value = scalar_value
        self._scalar_one_or_none_value = scalar_one_or_none_value
        self._scalars_values = scalars_values or []

    def scalar(self):
        return self._scalar_value

    def scalar_one_or_none(self):
        return self._scalar_one_or_none_value

    def scalars(self):
        return SimpleNamespace(all=lambda: self._scalars_values)


class _FakeDB:
    def __init__(self, execute_results=None):
        self.execute_results = list(execute_results or [])
        self.added = []
        self.commit_calls = 0
        self._next_id = 1

    def add(self, obj):
        if isinstance(obj, VocabLearningLog) and getattr(obj, "id", None) is None:
            obj.id = self._next_id
            self._next_id += 1
        self.added.append(obj)

    async def commit(self):
        self.commit_calls += 1

    async def execute(self, _stmt):
        if not self.execute_results:
            raise AssertionError("No queued execute result")
        return self.execute_results.pop(0)


@pytest.mark.asyncio
async def test_inspect_word_logs_and_returns_parsed_data(monkeypatch):
    async def fake_run_in_threadpool(func, word):
        assert word == "Pivot"
        return [
            {"dictionary": "Collins COBUILD", "definition": "<span>collins</span>"},
            {"dictionary": "Longman LDOCE", "definition": "<span>ldoce</span>"},
        ]

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    monkeypatch.setattr(
        router.collins_parser,
        "parse",
        lambda html, word: _Parsed(True, {"source": "collins", "word": word}),
    )
    monkeypatch.setattr(
        router.ldoce_parser,
        "parse",
        lambda html, word: _Parsed(True, {"source": "ldoce", "word": word}),
    )

    db = _FakeDB()
    result = await router.inspect_word(
        word="Pivot",
        source_type="dictionary",
        source_id=None,
        context="We pivot quickly.",
        timestamp=None,
        user_id="u1",
        db=db,
    )

    assert result["word"] == "Pivot"
    assert result["logged"] is True
    assert result["review_item_created"] is False
    assert result["collins"]["source"] == "collins"
    assert result["ldoce"]["source"] == "ldoce"
    assert db.commit_calls == 1
    assert isinstance(db.added[0], VocabLearningLog)


@pytest.mark.asyncio
async def test_inspect_word_creates_review_item_for_repeated_epub_lookup(monkeypatch):
    async def fake_run_in_threadpool(func, word):
        return [{"dictionary": "Other", "definition": "<p>x</p>"}]

    monkeypatch.setattr(router, "run_in_threadpool", fake_run_in_threadpool)
    monkeypatch.setattr(
        router.collins_parser, "parse", lambda html, word: _Parsed(False, {})
    )
    monkeypatch.setattr(
        router.ldoce_parser, "parse", lambda html, word: _Parsed(False, {})
    )

    db = _FakeDB(
        execute_results=[
            _ExecResult(scalar_value=2),
            _ExecResult(scalar_value=None),
        ]
    )

    result = await router.inspect_word(
        word="pivot",
        source_type="epub",
        source_id="epub:book:1",
        context="We pivot quickly.",
        timestamp=3.4,
        user_id="u2",
        db=db,
    )

    assert result["review_item_created"] is True
    assert db.commit_calls == 2
    assert any(isinstance(item, ReviewItem) for item in db.added)


@pytest.mark.asyncio
async def test_get_word_history_returns_serialized_items():
    logs = [
        SimpleNamespace(
            id=1,
            source_type="epub",
            source_id="epub:a",
            context_sentence="A sentence",
            audio_timestamp=1.2,
            created_at=datetime(2025, 1, 1, tzinfo=UTC),
        ),
        SimpleNamespace(
            id=2,
            source_type="dictionary",
            source_id=None,
            context_sentence="Another",
            audio_timestamp=None,
            created_at=None,
        ),
    ]
    db = _FakeDB(execute_results=[_ExecResult(scalars_values=logs)])

    result = await router.get_word_history("Pivot", user_id="u3", db=db)

    assert result["word"] == "Pivot"
    assert result["total_encounters"] == 2
    assert result["history"][0]["source_type"] == "epub"
    assert result["history"][1]["created_at"] is None
