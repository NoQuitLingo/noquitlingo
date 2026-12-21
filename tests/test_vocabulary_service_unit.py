from datetime import datetime
from types import SimpleNamespace

import pytest

from app.models.learning.vocabulary_schemas import VocabularyContext
from app.services.learning import vocabulary_service


class _ScalarRows:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._rows))


class _ContextDb:
    def __init__(self, rows):
        self._rows = rows

    async def execute(self, _stmt):
        return _ScalarRows(self._rows)


@pytest.mark.asyncio
async def test_fetch_word_contexts_prefers_persisted_title_snapshots():
    now = datetime.utcnow()
    log = SimpleNamespace(
        id=1,
        word="run",
        source_type="epub",
        source_id="epub:book@u2:1",
        context_sentence="I run daily.",
        source_title_snapshot="Example Book",
        chapter_title_snapshot="Chapter Two",
        created_at=now,
    )

    result = await vocabulary_service.fetch_word_contexts(
        db=_ContextDb([log]),
        user_id="u1",
        word="run",
        limit=5,
        learning_language="en",
    )

    assert len(result) == 1
    assert result[0].source_title == "Example Book"
    assert result[0].chapter_title == "Chapter Two"
    assert result[0].source_label == "Chapter Two"


@pytest.mark.asyncio
async def test_fetch_word_usages_uses_pipeline(monkeypatch):
    calls = []

    async def _collect_usage_rows(
        db,
        user_id,
        word,
        fetch_limit,
        learning_language,
        item_type,
        excluded_context,
        source_type=None,
        source_id=None,
        scope="all",
    ):
        calls.append(
            (
                "collect",
                user_id,
                word,
                fetch_limit,
                excluded_context,
                source_type,
                source_id,
                scope,
            )
        )
        return [
            {
                "source_type": "epub",
                "source_id": "epub:book:1",
                "context_sentence": "I run daily.",
                "created_at": datetime.utcnow(),
                "word": word,
            }
        ]

    def _dedupe_and_rank_usage_rows(rows, exclude_sentence):
        calls.append(("dedupe", exclude_sentence))
        return rows

    async def _enrich_source_titles(db, user_id, usage_rows):
        calls.append(("enrich", user_id, len(usage_rows)))
        return usage_rows

    def _map_usage_rows_to_schema(
        usage_rows, word_lower, limit, learning_language, item_type
    ):
        calls.append(("map", word_lower, limit))
        _ = usage_rows
        return [
            VocabularyContext(
                learning_language=learning_language,
                item_type=item_type,
                canonical_text=word_lower,
                source_type="epub",
                source_id="epub:book:1",
                source_title="Book",
                source_label="Book",
                context_sentence="I run daily.",
                created_at=datetime.utcnow(),
                word=word_lower,
            )
        ]

    monkeypatch.setattr(
        vocabulary_service.vocabulary_usage_pipeline,
        "collect_usage_rows",
        _collect_usage_rows,
    )
    monkeypatch.setattr(
        vocabulary_service.vocabulary_usage_pipeline,
        "dedupe_and_rank_usage_rows",
        _dedupe_and_rank_usage_rows,
    )
    monkeypatch.setattr(
        vocabulary_service.vocabulary_usage_pipeline,
        "enrich_source_titles",
        _enrich_source_titles,
    )
    monkeypatch.setattr(
        vocabulary_service.vocabulary_usage_pipeline,
        "map_usage_rows_to_schema",
        _map_usage_rows_to_schema,
    )

    result = await vocabulary_service.fetch_word_usages(
        db=object(),
        user_id="u1",
        word="run",
        limit=5,
        learning_language="en",
        exclude_sentence="ignored",
        source_type="epub",
        source_id="epub:book-a@u2:3",
        scope="current_book",
    )

    assert len(result) == 1
    assert result[0].word == "run"
    assert [entry[0] for entry in calls] == ["collect", "dedupe", "enrich", "map"]
    assert calls[0] == (
        "collect",
        "u1",
        "run",
        200,
        "ignored",
        "epub",
        "epub:book-a@u2:3",
        "current_book",
    )
