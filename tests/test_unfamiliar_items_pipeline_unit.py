from datetime import UTC, datetime, timedelta

from app.models.learning.vocabulary_schemas import UnfamiliarItem, UnfamiliarItemContext
from app.services.learning import unfamiliar_items_pipeline as pipeline


def test_unfamiliar_pipeline_excludes_mastered_tokens():
    acc = pipeline.UnfamiliarAccumulator()
    run_entry = acc.ensure_item("run", "word")
    run_entry["encounter_count"] = 3
    phrase_entry = acc.ensure_item("take off", "phrase")
    phrase_entry["encounter_count"] = 2

    items = pipeline.finalize_unfamiliar_items(
        items_map=acc.items_map,
        mastered_items={"run"},
        item_type="all",
        q=None,
    )

    assert len(items) == 1
    assert items[0].text == "take off"


def test_unfamiliar_pipeline_sorts_by_difficulty_mode():
    now = datetime.utcnow()
    items = [
        UnfamiliarItem(
            text="easy",
            item_type="word",
            encounter_count=3,
            last_seen_at=now,
            source_types=["epub"],
            in_review_queue=False,
            next_review_at=None,
            review_repetition=0,
            difficulty_score=0.3,
            proficiency_status=None,
            exposure_count=1,
            huh_count=0,
            sample_contexts=[],
        ),
        UnfamiliarItem(
            text="hard",
            item_type="word",
            encounter_count=2,
            last_seen_at=now - timedelta(minutes=1),
            source_types=["epub"],
            in_review_queue=False,
            next_review_at=None,
            review_repetition=0,
            difficulty_score=0.9,
            proficiency_status=None,
            exposure_count=5,
            huh_count=2,
            sample_contexts=[],
        ),
    ]

    sorted_items = pipeline.sort_unfamiliar_items(items, sort="difficulty")

    assert sorted_items[0].text == "hard"


def test_unfamiliar_pipeline_limits_contexts_to_three():
    acc = pipeline.UnfamiliarAccumulator()
    entry = acc.ensure_item("run", "word")

    now = datetime.utcnow()
    for idx in range(5):
        acc.add_context(
            entry,
            sentence=f"context {idx}",
            source_type="epub",
            source_id="epub:book:1",
            seen_at=now - timedelta(minutes=idx),
        )

    items = pipeline.finalize_unfamiliar_items(
        items_map=acc.items_map,
        mastered_items=set(),
        item_type="all",
        q=None,
    )

    assert len(items) == 1
    assert len(items[0].sample_contexts) == 3
    assert isinstance(items[0].sample_contexts[0], UnfamiliarItemContext)


def test_unfamiliar_pipeline_handles_mixed_naive_and_aware_last_seen_updates():
    acc = pipeline.UnfamiliarAccumulator()
    entry = acc.ensure_item("run", "word")

    acc.update_last_seen(entry, datetime(2026, 4, 13, 9, 0, 0, tzinfo=UTC))
    acc.update_last_seen(entry, datetime(2026, 4, 13, 9, 1, 0))

    assert entry["last_seen_at"] == datetime(2026, 4, 13, 9, 1, 0, tzinfo=UTC)


def test_unfamiliar_pipeline_sorts_mixed_naive_and_aware_context_times():
    acc = pipeline.UnfamiliarAccumulator()
    entry = acc.ensure_item("run", "word")

    acc.add_context(
        entry,
        sentence="older aware",
        source_type="epub",
        source_id="epub:book:1",
        seen_at=datetime(2026, 4, 13, 8, 59, 0, tzinfo=UTC),
    )
    acc.add_context(
        entry,
        sentence="newer naive",
        source_type="epub",
        source_id="epub:book:1",
        seen_at=datetime(2026, 4, 13, 9, 0, 0),
    )

    items = pipeline.finalize_unfamiliar_items(
        items_map=acc.items_map,
        mastered_items=set(),
        item_type="all",
        q=None,
    )

    assert [ctx.context_sentence for ctx in items[0].sample_contexts[:2]] == [
        "newer naive",
        "older aware",
    ]
