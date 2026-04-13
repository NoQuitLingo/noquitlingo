from datetime import datetime, timedelta, timezone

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
