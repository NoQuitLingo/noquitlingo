"""Review discovery must admit the same indexed sources as local prepare."""

from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.api.routers.learning import review
from app.core.datetime_utils import utc_now
from app.models.orm import (
    LibraryEntry,
    ReadingReviewItem,
    ReviewSchedule,
    SentenceReviewItem,
)
from app.services.learning.local_learning_service import prepare_learning
from app.services.learning.reading_review_service import get_due_reading_queue
from app.services.learning.reading_target_review_service import enroll_target
from tests.review_test_factory import (
    readable_review_source,
    reading_review_item,
    sentence_review_item,
)


@pytest.mark.asyncio
async def test_unindexed_sources_are_filtered_before_limits_without_deleting_items(
    db_session,
):
    now = utc_now()
    await readable_review_source(db_session, source_id="epub:ready:0", user_id="u1")
    orphan = sentence_review_item(
        user_id="u1",
        source_id="manual:orphan",
        sentence_index=0,
        sentence_text="Retained legacy evidence.",
        due_at=now - timedelta(days=2),
    )
    ready = sentence_review_item(
        user_id="u1",
        source_id="epub:ready:0",
        sentence_index=0,
        sentence_text="Ready evidence.",
        due_at=now - timedelta(days=1),
    )
    db_session.add_all([orphan, ready])
    await db_session.flush()
    due = await review.get_review_queue(user_id="u1", limit=1, db=db_session)
    random = await review.get_random_review(user_id="u1", limit=1, db=db_session)
    assert due.count == random.count == 1
    assert [item.id for item in due.items] == [ready.id]
    assert [item.id for item in random.items] == [ready.id]
    assert await db_session.get(SentenceReviewItem, orphan.id) is orphan
    assert orphan.schedule.status == "active"


@pytest.mark.asyncio
@pytest.mark.parametrize("source_type", ["epub", "plain_text"])
@pytest.mark.parametrize(
    "condition",
    [
        "available",
        "missing_membership",
        "removed_membership",
        "foreign_membership",
        "foreign_owner",
        "inactive_source",
        "inactive_item",
        "inactive_unit",
        "missing_revision",
        "empty_revision",
        "non_sentence",
    ],
)
async def test_queue_admission_matches_prepare_and_preserves_learning(
    db_session, source_type, condition
):
    now = utc_now()
    source_id = f"{source_type}:book:0"
    source, book, unit = await readable_review_source(
        db_session, source_id=source_id, source_type=source_type, user_id="u1"
    )
    membership = await db_session.scalar(
        select(LibraryEntry).where(LibraryEntry.source_item_id == book.id)
    )
    sentence = sentence_review_item(
        user_id="u1",
        source_id=source_id,
        sentence_index=0,
        sentence_text="Retained evidence.",
        due_at=now - timedelta(days=1),
    )
    reading = reading_review_item(
        user_id="u1",
        source_type=source_type,
        unit_source_id=source_id,
        title="Retained chapter",
        due_at=now - timedelta(days=1),
    )
    db_session.add_all([sentence, reading])
    await db_session.flush()
    target = await enroll_target(
        learning_language="en",
        db=db_session,
        user_id="u1",
        source_id=source_id,
        sentence_index=0,
        sentence_text="Retained evidence.",
        kind="sentence",
        text="Retained evidence.",
        enrolled_at=now - timedelta(days=2),
    )
    target_schedule = await db_session.get(ReviewSchedule, target.schedule_id)
    original_due = [
        sentence.schedule.due_at,
        reading.schedule.due_at,
        target_schedule.due_at,
    ]

    if condition == "missing_membership":
        await db_session.delete(membership)
    elif condition == "removed_membership":
        membership.status = "removed"
        membership.removed_at = now
    elif condition == "foreign_membership":
        membership.user_id = "other"
    elif condition == "foreign_owner":
        book.detail_json = {"source_format": source_type, "owner_user_id": "other"}
    elif condition == "inactive_source":
        source.status = "removed"
    elif condition == "inactive_item":
        book.status = "removed"
    elif condition == "inactive_unit":
        unit.status = "missing"
    elif condition in {"missing_revision", "empty_revision"}:
        revision = None if condition == "missing_revision" else ""
        if source_type == "epub":
            book.active_epub_artifact_key = revision
        else:
            book.checksum = revision
    elif condition == "non_sentence":
        unit.progress_unit = "page"
    await db_session.flush()

    admitted = (
        condition == "available"
        or (
            source_type == "plain_text"
            and condition
            in {"missing_membership", "removed_membership", "foreign_membership"}
        )
        or (source_type == "epub" and condition == "foreign_owner")
    )
    due = await review.get_review_queue(user_id="u1", limit=1, db=db_session)
    random = await review.get_random_review(user_id="u1", limit=1, db=db_session)
    reading_items, due_count, total_count = await get_due_reading_queue(
        db=db_session, user_id="u1", now=now, limit=1
    )
    assert due.count == random.count == due_count == total_count == int(admitted)
    assert [item.id for item in due.items] == ([sentence.id] if admitted else [])
    assert [item.id for item in random.items] == ([sentence.id] if admitted else [])
    assert [item.id for item in reading_items] == ([reading.id] if admitted else [])
    # The legacy queues still project the retained rows. Preparation now
    # admits the independent UUID target, not either historical schedule.
    if admitted:
        prepared = await prepare_learning(
            db_session, user_id="u1", domain="reading-target", target=target.id
        )
        assert prepared.data["eligible"] is True
        assert prepared.data["target"]["source_id"] == source_id
    else:
        with pytest.raises(HTTPException) as failure:
            await prepare_learning(
                db_session, user_id="u1", domain="reading-target", target=target.id
            )
        assert failure.value.status_code == 404
        assert failure.value.detail == "learning_source_unavailable"

    # Admission is a read projection. Restore access/readiness and the same
    # saved Items/Schedules must return, without re-enrollment or schedule edits.
    source.status = book.status = unit.status = "active"
    unit.progress_unit = "sentence"
    book.active_epub_artifact_key = "a" * 64
    book.checksum = "revision-1"
    book.detail_json = {"source_format": source_type, "owner_user_id": "u1"}
    if condition == "missing_membership":
        db_session.add(
            LibraryEntry(user_id="u1", source_item_id=book.id, status="active")
        )
    else:
        membership.status = "active"
        membership.removed_at = None
        membership.user_id = "u1"
    await db_session.flush()
    restored = await review.get_review_queue(user_id="u1", db=db_session)
    restored_reading, restored_due, restored_total = await get_due_reading_queue(
        db=db_session, user_id="u1", now=now
    )
    assert [item.id for item in restored.items] == [sentence.id]
    assert [item.id for item in restored_reading] == [reading.id]
    assert restored_due == restored_total == 1
    assert await db_session.get(SentenceReviewItem, sentence.id) is sentence
    assert await db_session.get(ReadingReviewItem, reading.id) is reading
    prepared = await prepare_learning(
        db_session, user_id="u1", domain="reading-target", target=target.id
    )
    assert prepared.data["target"]["id"] == target.id
    assert prepared.data["eligible"] is True
    schedules = list(
        (
            await db_session.scalars(
                select(ReviewSchedule)
                .where(
                    ReviewSchedule.id.in_(
                        [sentence.schedule_id, reading.schedule_id, target.schedule_id]
                    )
                )
                .order_by(ReviewSchedule.id)
            )
        ).all()
    )
    assert [schedule.status for schedule in schedules] == ["active", "active", "active"]
    assert [schedule.due_at for schedule in schedules] == original_due
