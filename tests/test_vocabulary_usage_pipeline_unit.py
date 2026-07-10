from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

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
async def test_collect_usage_rows_current_book_scope_filters_epub_sources(monkeypatch):
    updated_at = datetime(2026, 4, 30, 12, 0, tzinfo=timezone.utc)
    db = _FakeDb(
        [
            [
                SimpleNamespace(
                    source_type="epub",
                    source_id="epub:book-a@u2:0",
                    context_sentence="Run fast.",
                    created_at=updated_at,
                ),
                SimpleNamespace(
                    source_type="epub",
                    source_id="epub:book-b@u2:0",
                    context_sentence="Run elsewhere.",
                    created_at=updated_at,
                ),
            ],
            [
                SimpleNamespace(
                    source_type="epub",
                    source_id="epub:book-a@u2:1",
                    sentence_text="They run daily.",
                    updated_at=updated_at,
                )
            ],
            [
                SimpleNamespace(
                    source_id="epub:book-a@u2:2",
                    sentence_text="Run it again.",
                    created_at=updated_at,
                ),
                SimpleNamespace(
                    source_id="epub:book:0",
                    sentence_text="Run in an old source.",
                    created_at=updated_at,
                ),
                SimpleNamespace(
                    source_id="epub:book-a:4",
                    sentence_text="Run in the legacy version of this book.",
                    created_at=updated_at,
                ),
            ],
        ]
    )

    async def _unexpected_get_content(*args, **kwargs):
        raise AssertionError("usages must not parse EPUB content in request path")

    monkeypatch.setattr(
        pipeline,
        "content_service",
        SimpleNamespace(get_content=_unexpected_get_content),
        raising=False,
    )

    rows = await pipeline.collect_usage_rows(
        db=db,
        user_id="u1",
        word="run",
        fetch_limit=10,
        excluded_context="",
        source_type="epub",
        source_id="epub:book-a@u2:3",
        scope="current_book",
    )

    assert {row["source_id"] for row in rows} == {
        "epub:book-a@u2:0",
        "epub:book-a@u2:1",
        "epub:book-a@u2:2",
    }
    assert all("content_progress" not in stmt.lower() for stmt in db.statements)


def test_source_id_matches_usage_scope_current_epub_book():
    assert pipeline.source_id_matches_usage_scope(
        "epub:book-a@u2:4",
        source_type="epub",
        source_id="epub:book-a@u2:1",
        scope="current_book",
    )
    assert not pipeline.source_id_matches_usage_scope(
        "epub:book-b@u2:4",
        source_type="epub",
        source_id="epub:book-a@u2:1",
        scope="current_book",
    )
    assert not pipeline.source_id_matches_usage_scope(
        "epub:book-a:4",
        source_type="epub",
        source_id="epub:book-a@u2:1",
        scope="current_book",
    )


@pytest.mark.asyncio
async def test_enrich_source_titles_skips_metadata_lookup_for_complete_snapshots(
    monkeypatch,
):
    async def _unexpected_title_lookup(*args, **kwargs):
        raise AssertionError("complete title snapshots must skip metadata lookup")

    monkeypatch.setattr(pipeline, "_build_source_title_maps", _unexpected_title_lookup)
    rows = [
        {
            "source_type": "epub",
            "source_id": "epub:book:1",
            "source_title_hint": "Example Book",
            "chapter_title_hint": "Chapter Two",
            "context_sentence": "I run daily.",
            "created_at": datetime.utcnow(),
            "word": "run",
        }
    ]

    enriched = await pipeline.enrich_source_titles(object(), "u1", rows)

    assert enriched[0]["source_title"] == "Example Book"
    assert enriched[0]["chapter_title"] == "Chapter Two"
