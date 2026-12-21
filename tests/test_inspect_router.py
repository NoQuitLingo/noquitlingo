from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from app.api.routers.ai_tools import inspect as router
from app.models.orm import VocabLearningLog


class _Parsed:
    def __init__(self, found: bool, payload: dict, source_id: str = "free_ecdict"):
        self.found = found
        self._payload = payload
        self.source_id = source_id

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

    async def scalar(self, _stmt):
        return (await self.execute(_stmt)).scalar()


@pytest.mark.asyncio
async def test_inspect_word_logs_and_returns_parsed_data(monkeypatch):
    class _Service:
        async def lookup_sources(self, word):
            return [
                _Parsed(
                    True,
                    {"source_id": "free_ecdict", "word": word},
                    source_id="free_ecdict",
                )
            ]

    async def _record_lookup(**kwargs):
        assert kwargs["word"] == "Pivot"
        return SimpleNamespace(
            identity=SimpleNamespace(canonical_text="pivot"),
            changed=True,
            record_id=7,
            lookup_count=1,
            word="pivot",
            source_type="dictionary",
            source_id=None,
        )

    async def _invalidate(_user_id):
        return None

    monkeypatch.setattr(router, "dictionary_query_service", _Service())
    monkeypatch.setattr(router, "record_vocabulary_lookup", _record_lookup)
    monkeypatch.setattr(router, "invalidate_lookup_log_write", _invalidate)

    db = _FakeDB()
    result = await router.inspect_word(
        learning_language="en",
        item_type="word",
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
    assert "review_item_created" not in result
    assert result["log_id"] == 7
    assert result["lookup_count"] == 1
    assert result["sources"][0]["source_id"] == "free_ecdict"
    assert db.commit_calls == 0


@pytest.mark.asyncio
async def test_inspect_word_never_enrolls_sentence_review(monkeypatch, db_session):
    from tests.review_test_factory import readable_review_source

    class _Service:
        async def lookup_sources(self, word):
            return [_Parsed(False, {}, source_id="free_ecdict")]

    async def _record_lookup(**_kwargs):
        return SimpleNamespace(
            identity=SimpleNamespace(canonical_text="pivot"),
            changed=True,
            record_id=8,
            lookup_count=2,
            word="pivot",
            source_type="epub",
            source_id="epub:book:1",
        )

    async def _invalidate(_user_id):
        return None

    monkeypatch.setattr(router, "dictionary_query_service", _Service())
    monkeypatch.setattr(router, "record_vocabulary_lookup", _record_lookup)
    monkeypatch.setattr(router, "invalidate_lookup_log_write", _invalidate)

    await readable_review_source(db_session, source_id="epub:book:1", user_id="u2")

    result = await router.inspect_word(
        content_revision="a" * 64,
        learning_language="en",
        item_type="word",
        word="pivot",
        source_type="epub",
        source_id="epub:book:1",
        context="We pivot quickly.",
        timestamp=3.4,
        user_id="u2",
        db=db_session,
    )

    assert "review_item_created" not in result
    assert result["lookup_count"] == 2
    assert not db_session.new


@pytest.mark.asyncio
async def test_get_word_history_returns_serialized_items():
    logs = [
        SimpleNamespace(
            id=1,
            source_type="epub",
            source_id="epub:a",
            context_sentence="A sentence",
            audio_timestamp=1.2,
            lookup_count=2,
            first_looked_up_at=datetime(2025, 1, 1, tzinfo=UTC),
            last_looked_up_at=datetime(2025, 1, 2, tzinfo=UTC),
        ),
        SimpleNamespace(
            id=2,
            source_type="dictionary",
            source_id=None,
            context_sentence="Another",
            audio_timestamp=None,
            lookup_count=1,
            first_looked_up_at=datetime(2025, 2, 1, tzinfo=UTC),
            last_looked_up_at=datetime(2025, 2, 1, tzinfo=UTC),
        ),
    ]
    db = _FakeDB(execute_results=[_ExecResult(scalars_values=logs)])

    result = await router.get_word_history(
        "Pivot", learning_language="en", item_type="word", user_id="u3", db=db
    )

    assert result["word"] == "Pivot"
    assert result["total_encounters"] == 3
    assert result["history"][0]["source_type"] == "epub"
    assert result["history"][0]["lookup_count"] == 2
    assert result["history"][1]["created_at"] == "2025-02-01T00:00:00+00:00"
