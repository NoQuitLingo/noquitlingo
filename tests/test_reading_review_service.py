from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select


def _now() -> datetime:
    return datetime(2026, 8, 10, 12, 0, tzinfo=UTC)


async def _add_reading_unit(db_session, *, source_id: str = "epub:book:0") -> None:
    from app.models.orm import ContentSource, SourceItem, SourceItemUnit

    source = ContentSource(
        source_id="builtin:reading:test",
        source_type="reading",
        title="Reading",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        title="Book",
        item_type="book",
        status="active",
        detail_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=12,
            content_profile="prose",
            status="active",
            detail_json={},
        )
    )
    await db_session.flush()


def test_reading_rating_mapper_uses_persisted_unique_signal_count():
    from app.services.learning.reading_review_service import (
        READING_RATING_MAPPER_VERSION,
        map_reading_signal_count_to_rating,
    )

    assert READING_RATING_MAPPER_VERSION == "reading-rating-v1"
    assert map_reading_signal_count_to_rating(0) == "Good"
    assert map_reading_signal_count_to_rating(1) == "Hard"
    assert map_reading_signal_count_to_rating(2) == "Hard"
    assert map_reading_signal_count_to_rating(3) == "Again"
    assert map_reading_signal_count_to_rating(99) == "Again"


def test_reading_evidence_key_is_versioned_and_normalized():
    from app.services.learning.reading_review_service import (
        build_reading_evidence_key,
    )

    first = build_reading_evidence_key(
        unit_source_id=" epub:book:0 ",
        sentence_index=4,
        query=" Big   Deal ",
        query_type="phrase",
    )
    second = build_reading_evidence_key(
        unit_source_id="epub:book:0",
        sentence_index=4,
        query="big deal",
        query_type="phrase",
    )

    assert first == second
    assert first.startswith("reading-evidence-v1:")


@pytest.mark.asyncio
async def test_ordinary_query_enrolls_once_without_moving_active_due(db_session):
    from app.services.learning.reading_review_service import (
        record_ordinary_reading_query,
    )

    await _add_reading_unit(db_session)
    observed_at = _now()
    first = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=4,
        sentence_text="A big deal needs context.",
        query="Big deal",
        title="Chapter 1",
        subtitle="Book",
        observed_at=observed_at,
        commit=False,
    )
    first_due = first.schedule.due_at

    second = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=4,
        sentence_text="A big deal needs context.",
        query=" big   deal ",
        title="Chapter 1",
        subtitle="Book",
        observed_at=observed_at + timedelta(hours=2),
        commit=False,
    )

    assert first.created is True
    assert second.created is False
    assert second.item.id == first.item.id
    assert first_due == observed_at + timedelta(hours=24)
    assert second.schedule.due_at == first_due
    assert second.evidence.occurrence_count == 2


@pytest.mark.asyncio
async def test_reading_session_resumes_and_completion_is_idempotent(db_session):
    from app.models.orm import ReviewTransition
    from app.services.learning.reading_review_service import (
        complete_reading_review_session,
        record_ordinary_reading_query,
        record_reading_session_signal,
        start_reading_review_session,
    )

    await _add_reading_unit(db_session)
    enrolled_at = _now() - timedelta(days=2)
    enrolled = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=1,
        sentence_text="First difficult sentence.",
        query="difficult",
        title="Chapter 1",
        subtitle="Book",
        observed_at=enrolled_at,
        commit=False,
    )
    first_start = await start_reading_review_session(
        db=db_session,
        user_id="u1",
        item_id=enrolled.item.id,
        started_at=_now(),
        commit=False,
    )
    resumed = await start_reading_review_session(
        db=db_session,
        user_id="u1",
        item_id=enrolled.item.id,
        started_at=_now(),
        commit=False,
    )

    assert first_start.resumed is False
    assert [target.normalized_query for target in first_start.review_targets] == [
        "difficult"
    ]
    assert first_start.highlight_sentence_indexes == (1,)
    assert resumed.resumed is True
    assert [target.normalized_query for target in resumed.review_targets] == [
        "difficult"
    ]
    assert resumed.highlight_sentence_indexes == (1,)
    assert resumed.session.id == first_start.session.id

    await record_reading_session_signal(
        db=db_session,
        user_id="u1",
        session_id=first_start.session.id,
        unit_source_id="epub:book:0",
        sentence_index=3,
        sentence_text="Another difficult sentence.",
        query="another",
        observed_at=_now(),
        commit=False,
    )
    await record_reading_session_signal(
        db=db_session,
        user_id="u1",
        session_id=first_start.session.id,
        unit_source_id="epub:book:0",
        sentence_index=3,
        sentence_text="Another difficult sentence.",
        query="another",
        observed_at=_now() + timedelta(seconds=1),
        commit=False,
    )

    first_completion = await complete_reading_review_session(
        db=db_session,
        user_id="u1",
        session_id=first_start.session.id,
        answered_at=_now(),
        commit=False,
    )
    second_completion = await complete_reading_review_session(
        db=db_session,
        user_id="u1",
        session_id=first_start.session.id,
        answered_at=_now() + timedelta(seconds=5),
        commit=False,
    )

    transition_count = await db_session.scalar(
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == enrolled.schedule.id)
    )
    assert first_completion == second_completion
    assert first_completion.signal_count == 1
    assert first_completion.rating == "Hard"
    assert transition_count == 1


@pytest.mark.asyncio
async def test_new_reading_session_starts_at_first_unmastered_evidence_and_resumes_progress(
    db_session,
):
    from app.services.learning.lexical_mastery_service import set_lexical_mastery
    from app.services.learning.reading_review_service import (
        record_ordinary_reading_query,
        start_reading_review_session,
        update_reading_review_progress,
    )

    await _add_reading_unit(db_session)
    observed_at = _now() - timedelta(days=2)
    enrolled = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=8,
        sentence_text="The final visible clue appears here.",
        query="final",
        observed_at=observed_at,
        commit=False,
    )
    await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=2,
        sentence_text="The mastered clue appears first.",
        query="mastered",
        observed_at=observed_at + timedelta(seconds=1),
        commit=False,
    )
    await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=5,
        sentence_text="The first active clue appears here.",
        query="active",
        observed_at=observed_at + timedelta(seconds=2),
        commit=False,
    )
    await set_lexical_mastery(
        db=db_session,
        user_id="u1",
        text="mastered",
        mastered=True,
        commit=False,
        invalidate=False,
    )

    started = await start_reading_review_session(
        db=db_session,
        user_id="u1",
        item_id=enrolled.item.id,
        started_at=_now(),
        commit=False,
    )

    assert started.resumed is False
    assert [target.normalized_query for target in started.review_targets] == [
        "active",
        "final",
    ]
    assert started.highlight_sentence_indexes == (5, 8)
    assert started.session.progress_state == {"sentence_index": 5}
    assert started.session.progress_updated_at == _now()

    await update_reading_review_progress(
        db=db_session,
        user_id="u1",
        session_id=started.session.id,
        sentence_index=9,
        updated_at=_now() + timedelta(minutes=1),
        commit=False,
    )
    resumed = await start_reading_review_session(
        db=db_session,
        user_id="u1",
        item_id=enrolled.item.id,
        started_at=_now() + timedelta(minutes=2),
        commit=False,
    )

    assert resumed.resumed is True
    assert resumed.highlight_sentence_indexes == (5, 8)
    assert resumed.session.id == started.session.id
    assert resumed.session.progress_state == {"sentence_index": 9}


@pytest.mark.asyncio
async def test_reading_completion_rejects_a_session_whose_schedule_was_paused(
    db_session,
):
    from app.models.orm import ReviewTransition
    from app.services.learning.reading_review_service import (
        complete_reading_review_session,
        record_ordinary_reading_query,
        start_reading_review_session,
    )
    from app.services.learning.review_scheduling_service import (
        ScheduleInactiveError,
        pause_schedule,
    )

    await _add_reading_unit(db_session)
    enrolled = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=1,
        sentence_text="A difficult sentence.",
        query="difficult",
        observed_at=_now() - timedelta(days=2),
        commit=False,
    )
    started = await start_reading_review_session(
        db=db_session,
        user_id="u1",
        item_id=enrolled.item.id,
        started_at=_now(),
        commit=False,
    )
    pause_schedule(enrolled.schedule)
    await db_session.flush()

    with pytest.raises(ScheduleInactiveError):
        await complete_reading_review_session(
            db=db_session,
            user_id="u1",
            session_id=started.session.id,
            answered_at=_now(),
            commit=False,
        )

    transition_count = await db_session.scalar(
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == enrolled.schedule.id)
    )
    assert transition_count == 0
    assert started.session.status == "unfinished"


@pytest.mark.asyncio
async def test_mastery_pauses_and_a_new_effective_query_reactivates(db_session):
    from app.services.learning.lexical_mastery_service import set_lexical_mastery
    from app.services.learning.reading_review_service import (
        reconcile_reading_review_mastery,
        record_ordinary_reading_query,
    )

    await _add_reading_unit(db_session)
    first = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=4,
        sentence_text="Clarity matters.",
        query="clarity",
        observed_at=_now(),
        commit=False,
    )
    original_due = first.schedule.due_at
    await set_lexical_mastery(
        db=db_session,
        user_id="u1",
        text="clarity",
        mastered=True,
        commit=False,
        invalidate=False,
    )
    paused = await reconcile_reading_review_mastery(
        db=db_session,
        user_id="u1",
        query_type="word",
        normalized_query="clarity",
    )

    assert paused == 1
    assert first.schedule.status == "paused"
    assert first.schedule.due_at == original_due

    await set_lexical_mastery(
        db=db_session,
        user_id="u1",
        text="clarity",
        mastered=False,
        commit=False,
        invalidate=False,
    )
    assert first.schedule.status == "paused"

    observed_at = _now() + timedelta(days=3)
    again = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=4,
        sentence_text="Clarity matters.",
        query="clarity",
        observed_at=observed_at,
        commit=False,
    )
    assert again.schedule.status == "active"
    assert again.schedule.due_at == observed_at + timedelta(hours=24)


@pytest.mark.asyncio
async def test_reading_queue_uses_schedule_and_canonical_unit_availability(db_session):
    from app.models.orm import SourceItemUnit
    from app.services.learning.reading_review_service import (
        get_due_reading_queue,
        record_ordinary_reading_query,
    )

    await _add_reading_unit(db_session)
    enrolled = await record_ordinary_reading_query(
        db=db_session,
        user_id="u1",
        source_type="epub",
        unit_source_id="epub:book:0",
        sentence_index=4,
        sentence_text="Clarity matters.",
        query="clarity",
        observed_at=_now() - timedelta(days=2),
        commit=False,
    )

    items, due_count, total_count = await get_due_reading_queue(
        db=db_session,
        user_id="u1",
        now=_now(),
    )
    assert [item.id for item in items] == [enrolled.item.id]
    assert due_count == 1
    assert total_count == 1

    unit = await db_session.scalar(
        select(SourceItemUnit).where(SourceItemUnit.source_id == "epub:book:0")
    )
    unit.status = "missing"
    await db_session.flush()

    items, due_count, total_count = await get_due_reading_queue(
        db=db_session,
        user_id="u1",
        now=_now(),
    )
    assert items == []
    assert due_count == 0
    assert total_count == 0
