from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select

from app.models.orm import (
    ContentSource,
    LibraryEntry,
    ReadingReviewItem,
    ReviewSchedule,
    SentenceReviewItem,
    SourceItem,
    SourceItemUnit,
)


async def readable_review_source(
    db, *, source_id: str, user_id: str = "default_user", source_type: str = "epub"
):
    """Seed the same owned, revisioned source that local prepare requires."""
    source = await db.scalar(
        select(ContentSource).where(ContentSource.source_id == "builtin:reading:local")
    )
    if source is None:
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Library",
            status="active",
        )
        db.add(source)
        await db.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=source_id,
        title="Book",
        item_type="book",
        status="active",
        active_epub_artifact_key="a" * 64 if source_type == "epub" else None,
        checksum="revision-1",
        detail_json={"source_format": source_type, "owner_user_id": user_id},
    )
    db.add(item)
    await db.flush()
    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id=source_id,
        source_type=source_type,
        unit_index=0,
        title="Chapter",
        progress_unit="sentence",
        progress_total=12,
        content_profile="prose",
        status="active",
    )
    db.add_all(
        [unit, LibraryEntry(user_id=user_id, source_item_id=item.id, status="active")]
    )
    await db.flush()
    return source, item, unit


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
