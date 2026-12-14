from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.models.orm import SentenceLearningRecord, VocabLearningLog
from app.services.learning import vocabulary_usage_pipeline as pipeline
from tests.review_test_factory import sentence_review_item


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
async def test_collect_usage_rows_current_book_scope_matches_epub_artifact_versions(
    monkeypatch,
):
    updated_at = datetime(2026, 4, 30, 12, 0, tzinfo=timezone.utc)
    artifact_id = "0123456789abcdef"
    db = _FakeDb(
        [
            [
                SimpleNamespace(
                    source_type="epub",
                    source_id=f"epub:{artifact_id}@u2:0",
                    context_sentence="Run fast.",
                    created_at=updated_at,
                ),
                SimpleNamespace(
                    source_type="reading",
                    source_id=f"epub:{artifact_id}@u4:1",
                    context_sentence="Run in the current model.",
                    created_at=updated_at,
                ),
                SimpleNamespace(
                    source_type="epub",
                    source_id=f"epub:{artifact_id}:2",
                    context_sentence="Run in a trustworthy v1 reference.",
                    created_at=updated_at,
                ),
                SimpleNamespace(
                    source_type="epub",
                    source_id="epub:fedcba9876543210@u4:0",
                    context_sentence="Run elsewhere.",
                    created_at=updated_at,
                ),
            ],
            [
                SimpleNamespace(
                    source_type="epub",
                    source_id=f"epub:{artifact_id}@u3:3",
                    sentence_text="They run daily.",
                    updated_at=updated_at,
                )
            ],
            [
                SimpleNamespace(
                    source_id=f"epub:{artifact_id}@u4:4",
                    sentence_text="Run it again.",
                    enrolled_at=updated_at,
                ),
                SimpleNamespace(
                    source_id="epub:fedcba9876543210@u4:1",
                    sentence_text="Run in an old source.",
                    enrolled_at=updated_at,
                ),
                SimpleNamespace(
                    source_id="epub:book.epub:4",
                    sentence_text="Run in an ambiguous legacy source.",
                    enrolled_at=updated_at,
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
        learning_language="en",
        item_type="word",
        db=db,
        user_id="u1",
        word="run",
        fetch_limit=10,
        excluded_context="",
        source_type="epub",
        source_id=f"epub:{artifact_id}@u4:5",
        scope="current_book",
    )

    assert {row["source_id"] for row in rows} == {
        f"epub:{artifact_id}@u2:0",
        f"epub:{artifact_id}@u4:1",
        f"epub:{artifact_id}:2",
        f"epub:{artifact_id}@u3:3",
        f"epub:{artifact_id}@u4:4",
    }
    assert all("content_progress" not in stmt.lower() for stmt in db.statements)


def test_source_id_matches_usage_scope_current_epub_book():
    assert pipeline.source_id_matches_usage_scope(
        "epub:0123456789abcdef@u2:4",
        source_type="epub",
        source_id="epub:0123456789abcdef@u4:1",
        scope="current_book",
    )
    assert pipeline.source_id_matches_usage_scope(
        "epub:0123456789abcdef:4",
        source_type="epub",
        source_id="epub:0123456789abcdef@u4:1",
        scope="current_book",
    )
    assert not pipeline.source_id_matches_usage_scope(
        "epub:0123456789abcdef0@u2:4",
        source_type="epub",
        source_id="epub:0123456789abcdef@u4:1",
        scope="current_book",
    )
    assert not pipeline.source_id_matches_usage_scope(
        "epub:book.epub:4",
        source_type="epub",
        source_id="epub:0123456789abcdef@u4:1",
        scope="current_book",
    )


def test_cross_model_epub_artifact_match_rejects_current_model_siblings():
    target = "epub:0123456789abcdef@u10:7"

    assert pipeline.source_ids_share_epub_artifact_across_unit_models(
        "epub:0123456789abcdef@u3:2",
        target,
    )
    assert pipeline.source_ids_share_epub_artifact_across_unit_models(
        "epub:0123456789abcdef:2",
        target,
    )
    assert not pipeline.source_ids_share_epub_artifact_across_unit_models(
        "epub:0123456789abcdef@u10:8",
        target,
    )
    assert not pipeline.source_ids_share_epub_artifact_across_unit_models(
        "epub:fedcba9876543210@u3:2",
        target,
    )


def test_current_book_scope_escapes_sql_wildcards_in_artifact_id(monkeypatch):
    monkeypatch.setattr(
        pipeline,
        "derive_epub_artifact_key",
        lambda _source_id: "epub:book%_literal",
    )
    stmt = pipeline._apply_source_scope(
        select(VocabLearningLog.id),
        VocabLearningLog.source_id,
        source_type="epub",
        source_id="epub:book%_literal@u4:1",
        scope="current_book",
    )

    compiled = stmt.compile()
    patterns = {value for value in compiled.params.values() if isinstance(value, str)}

    assert "ESCAPE" in str(compiled)
    assert patterns == {
        r"epub:book\%\_literal:%",
        r"epub:book\%\_literal@u%:%",
    }


@pytest.mark.asyncio
async def test_current_book_scope_filters_strictly_before_history_limit(db_session):
    now = datetime(2026, 4, 30, 12, 0, tzinfo=timezone.utc)
    artifact_id = "0123456789abcdef"
    valid_vocab_source_id = f"epub:{artifact_id}@u2:7"
    valid_sentence_source_id = f"epub:{artifact_id}@u4:8"
    db_session.add_all(
        [
            VocabLearningLog(
                user_id="u-current-book",
                word="run",
                lookup_key="usage-malformed",
                source_type="epub",
                source_id=f"epub:{artifact_id}@u4:1:extra",
                context_sentence="Run in malformed history.",
                first_looked_up_at=now,
                last_looked_up_at=now,
                created_at=now,
            ),
            VocabLearningLog(
                user_id="u-current-book",
                word="run",
                lookup_key="usage-prefixed",
                source_type="epub",
                source_id=f"epub:{artifact_id}0@u4:2",
                context_sentence="Run in a similarly prefixed artifact.",
                first_looked_up_at=now - timedelta(seconds=1),
                last_looked_up_at=now - timedelta(seconds=1),
                created_at=now - timedelta(seconds=1),
            ),
            VocabLearningLog(
                user_id="u-current-book",
                word="run",
                lookup_key="usage-valid",
                source_type="epub",
                source_id=valid_vocab_source_id,
                context_sentence="Run in valid legacy history.",
                first_looked_up_at=now - timedelta(seconds=2),
                last_looked_up_at=now - timedelta(seconds=2),
                created_at=now - timedelta(seconds=2),
            ),
            SentenceLearningRecord(
                user_id="u-current-book",
                source_type="sentence_study",
                source_id=valid_sentence_source_id,
                sentence_index=8,
                sentence_text="They run in the current model.",
                initial_response="clear",
                updated_at=now - timedelta(seconds=3),
            ),
        ]
    )
    await db_session.flush()

    rows = await pipeline.collect_usage_rows(
        learning_language="en",
        item_type="word",
        db=db_session,
        user_id="u-current-book",
        word="run",
        fetch_limit=1,
        excluded_context="",
        source_type="epub",
        source_id=f"epub:{artifact_id}@u4:3",
        scope="current_book",
    )

    assert {row["source_id"] for row in rows} == {
        valid_vocab_source_id,
        valid_sentence_source_id,
    }


@pytest.mark.asyncio
async def test_collect_usage_rows_reads_sentence_review_enrollment_time(db_session):
    enrolled_at = datetime(2026, 4, 30, 12, 0, tzinfo=timezone.utc)
    item = sentence_review_item(
        user_id="u-review-usage",
        source_id="manual:review-usage",
        sentence_index=0,
        sentence_text="They run every morning.",
        enrolled_at=enrolled_at,
    )
    db_session.add(item)
    await db_session.flush()

    rows = await pipeline.collect_usage_rows(
        learning_language="en",
        item_type="word",
        db=db_session,
        user_id="u-review-usage",
        word="run",
        fetch_limit=10,
        excluded_context="",
        source_type=None,
        source_id=None,
        scope="all",
    )

    review_row = next(row for row in rows if row["source_id"] == item.source_id)
    assert review_row["created_at"] == enrolled_at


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
