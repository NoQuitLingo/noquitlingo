from datetime import UTC, datetime, timedelta
from typing import Any

from app.models.orm import ReadingReviewItem, ReviewSchedule, SentenceReviewItem


def _aware(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def sentence_review_item(**values: Any) -> SentenceReviewItem:
    """Build a Sentence Item and its owned Schedule for tests."""
    enrolled_at = _aware(values.pop("enrolled_at", datetime.now(UTC)))
    due_at = _aware(values.pop("due_at", enrolled_at + timedelta(hours=24)))
    last_review_at = values.pop("last_review_at", None)
    if last_review_at is not None:
        last_review_at = _aware(last_review_at)

    schedule = values.pop(
        "schedule",
        ReviewSchedule(
            status="active",
            due_at=due_at,
            last_review_at=last_review_at,
            fsrs_state="learning",
            fsrs_step=0,
        ),
    )
    return SentenceReviewItem(
        schedule=schedule,
        user_id=values.pop("user_id", "default_user"),
        source_id=values.pop("source_id"),
        sentence_index=values.pop("sentence_index"),
        sentence_text=values.pop("sentence_text"),
        highlighted_items=values.pop("highlighted_items", []),
        difficulty_type=values.pop("difficulty_type", "vocabulary"),
        enrollment_reasons=values.pop("enrollment_reasons", ["legacy"]),
        enrolled_at=enrolled_at,
        **values,
    )


def reading_review_item(**values: Any) -> ReadingReviewItem:
    """Build a Reading Item and its independently owned Schedule for tests."""
    enrolled_at = _aware(values.pop("enrolled_at", datetime.now(UTC)))
    due_at = _aware(values.pop("due_at", enrolled_at + timedelta(hours=24)))
    last_review_at = values.pop("last_review_at", None)
    if last_review_at is not None:
        last_review_at = _aware(last_review_at)

    schedule = values.pop(
        "schedule",
        ReviewSchedule(
            status="active",
            due_at=due_at,
            last_review_at=last_review_at,
            fsrs_state="learning",
            fsrs_step=0,
        ),
    )
    return ReadingReviewItem(
        schedule=schedule,
        user_id=values.pop("user_id", "default_user"),
        source_type=values.pop("source_type", "epub"),
        unit_source_id=values.pop("unit_source_id"),
        title=values.pop("title"),
        subtitle=values.pop("subtitle", None),
        enrolled_at=enrolled_at,
        metadata_json=values.pop("metadata_json", {}),
        **values,
    )
