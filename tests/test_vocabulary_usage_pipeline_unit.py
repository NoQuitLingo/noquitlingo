from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from app.models.content.content_schemas import SourceType
from app.services.learning import vocabulary_usage_pipeline as pipeline


def _row(source_type, source_id, sentence, created_at):
    return {
        "source_type": source_type,
        "source_id": source_id,
        "context_sentence": sentence,
        "created_at": created_at,
        "word": "run",
    }


def test_usage_pipeline_deduplicates_same_sentence_by_source():
    now = datetime.utcnow()
    rows = [
        _row("epub", "epub:book:1", "I run daily.", now),
        _row("epub", "epub:book:1", "I run daily.", now - timedelta(minutes=1)),
        _row("epub", "epub:book:2", "I run daily.", now - timedelta(minutes=2)),
    ]

    ranked = pipeline.dedupe_and_rank_usage_rows(rows, exclude_sentence="")

    assert len(ranked) == 2
    assert ranked[0]["source_id"] == "epub:book:1"
    assert ranked[1]["source_id"] == "epub:book:2"


def test_usage_pipeline_respects_exclude_sentence():
    now = datetime.utcnow()
    rows = [
        _row("epub", "epub:book:1", "I run daily.", now),
        _row("epub", "epub:book:1", "You run daily.", now - timedelta(minutes=1)),
    ]

    ranked = pipeline.dedupe_and_rank_usage_rows(
        rows,
        exclude_sentence=" I   run   daily. ",
    )

    assert len(ranked) == 1
    assert ranked[0]["context_sentence"] == "You run daily."


def test_usage_pipeline_preserves_recent_sort_order():
    now = datetime.utcnow()
    rows = [
        _row("epub", "epub:book:1", "third", now - timedelta(minutes=3)),
        _row("epub", "epub:book:1", "first", now),
        _row("epub", "epub:book:1", "second", now - timedelta(minutes=1)),
    ]

    ranked = pipeline.dedupe_and_rank_usage_rows(rows, exclude_sentence="")

    assert [item["context_sentence"] for item in ranked] == ["first", "second", "third"]


def test_usage_pipeline_sorts_mixed_naive_and_aware_datetimes():
    now = datetime.utcnow()
    rows = [
        _row("epub", "epub:book:1", "naive newer", now),
        _row(
            "epub",
            "epub:book:1",
            "aware older",
            (now - timedelta(minutes=1)).replace(tzinfo=timezone.utc),
        ),
    ]

    ranked = pipeline.dedupe_and_rank_usage_rows(rows, exclude_sentence="")

    assert [item["context_sentence"] for item in ranked] == [
        "naive newer",
        "aware older",
    ]


class _RowsResult:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return list(self._rows)


class _FakeDb:
    def __init__(self, results):
        self._results = list(results)
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(str(stmt))
        if not self._results:
            raise AssertionError("No execute result queued")
        return _RowsResult(self._results.pop(0))


@pytest.mark.asyncio
async def test_collect_usage_rows_scans_recent_epub_content_progress(monkeypatch):
    updated_at = datetime(2026, 4, 30, 12, 0, tzinfo=timezone.utc)
    db = _FakeDb(
        [
            [],
            [],
            [],
            [
                SimpleNamespace(
                    source_id="epub:book:0",
                    started_at=datetime(2026, 4, 1, tzinfo=timezone.utc),
                    updated_at=updated_at,
                )
            ],
        ]
    )

    class _FakeContentService:
        async def get_content(self, source_type, *, filename, chapter_index):
            assert source_type == SourceType.EPUB
            assert filename == "book"
            assert chapter_index == 0
            return SimpleNamespace(full_text="Run fast. Walk slowly.", title="Book")

    monkeypatch.setattr(pipeline, "content_service", _FakeContentService())

    rows = await pipeline.collect_usage_rows(
        db=db,
        user_id="u1",
        word="run",
        fetch_limit=10,
        excluded_context="",
    )

    sql = " ".join(db.statements).lower()
    assert "content_progress" in sql
    assert "reading_sessions" not in sql
    assert rows[0]["source_id"] == "epub:book:0"
    assert rows[0]["created_at"] == updated_at
