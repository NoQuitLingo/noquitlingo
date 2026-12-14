from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import func, select

from tests.review_test_factory import readable_review_source


def _now() -> datetime:
    return datetime(2026, 8, 10, 12, 0, tzinfo=UTC)


async def _add_reading_unit(db_session, *, source_id: str = "epub:book:0") -> None:
    await readable_review_source(db_session, source_id=source_id, user_id="u1")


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
    from app.models.learning.reading_target_review_orm import ReadingReviewTarget
    from app.models.orm import (
        ReadingReviewEvidence,
        ReadingReviewItem,
        ReviewSchedule,
        SentenceReviewItem,
    )
    from app.services.learning.reading_review_service import (
        record_ordinary_reading_query,
    )

    await _add_reading_unit(db_session)
    observed_at = _now()
    first = await record_ordinary_reading_query(
        learning_language="en",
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
    assert isinstance(first, ReadingReviewTarget)
    schedule = await db_session.get(ReviewSchedule, first.schedule_id)
    assert schedule is not None
    first_due = schedule.due_at

    second = await record_ordinary_reading_query(
        learning_language="en",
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

    assert isinstance(second, ReadingReviewTarget)
    assert str(UUID(first.id)) == first.id
    assert second.id == first.id
    assert second.schedule_id == schedule.id
    assert (
        second.source_id,
        second.sentence_index,
        second.kind,
        second.lexical_key,
    ) == (
        "epub:book:0",
        4,
        "phrase",
        "big deal",
    )
    assert second.sentence_text == "A big deal needs context."
    assert second.enrolled_at == observed_at
    await db_session.refresh(schedule)
    assert first_due == observed_at + timedelta(hours=24)
    assert schedule.due_at == first_due
    for model in (ReadingReviewTarget, ReviewSchedule):
        assert await db_session.scalar(select(func.count()).select_from(model)) == 1
    for model in (ReadingReviewItem, ReadingReviewEvidence, SentenceReviewItem):
        assert await db_session.scalar(select(func.count()).select_from(model)) == 0


@pytest.mark.asyncio
async def test_mastery_pauses_and_a_new_effective_query_reactivates(db_session):
    from app.models.orm import ReviewSchedule
    from app.services.learning.lexical_mastery_service import set_lexical_mastery
    from app.services.learning.reading_review_service import (
        record_ordinary_reading_query,
    )

    await _add_reading_unit(db_session)
    query = {
        "learning_language": "en",
        "db": db_session,
        "user_id": "u1",
        "source_type": "epub",
        "unit_source_id": "epub:book:0",
        "sentence_index": 4,
        "sentence_text": "Clarity matters.",
        "query": "clarity",
        "commit": False,
    }
    first = await record_ordinary_reading_query(**query, observed_at=_now())
    assert first is not None
    schedule = await db_session.get(ReviewSchedule, first.schedule_id)
    assert schedule is not None
    original_due = schedule.due_at
    schedule.fsrs_state = "review"
    schedule.fsrs_step = None
    schedule.fsrs_stability = 8.25
    schedule.fsrs_difficulty = 5.5
    schedule.last_review_at = _now() - timedelta(days=1)
    await db_session.flush()

    # Imported history can include a language that is currently disabled.
    from app.models.learning.reading_target_review_orm import ReadingReviewTarget
    from app.services.learning.review_scheduling_service import create_schedule

    other_schedule = await create_schedule(
        db=db_session, enrolled_at=_now(), status="active"
    )
    db_session.add(
        ReadingReviewTarget(
            user_id="u1",
            learning_language="es",
            schedule_id=other_schedule.id,
            source_id=first.source_id,
            source_type=first.source_type,
            sentence_index=first.sentence_index,
            sentence_text=first.sentence_text,
            kind="word",
            lexical_key="clarity",
            enrolled_at=_now(),
        )
    )
    await db_session.flush()

    # Known reconciles the target owner, not historical aggregate schedules.
    await set_lexical_mastery(
        learning_language="en",
        item_type="word",
        db=db_session,
        user_id="u1",
        text="clarity",
        mastered=True,
        commit=False,
        invalidate=False,
    )
    await db_session.refresh(schedule)
    assert schedule.status == "paused"
    assert schedule.due_at == original_due
    await db_session.refresh(other_schedule)
    assert other_schedule.status == "active"

    still_known = await record_ordinary_reading_query(
        **query, observed_at=_now() + timedelta(days=2)
    )
    assert still_known.id == first.id
    await db_session.refresh(schedule)
    assert schedule.status == "paused"
    assert schedule.due_at == original_due

    await set_lexical_mastery(
        learning_language="en",
        item_type="word",
        db=db_session,
        user_id="u1",
        text="clarity",
        mastered=False,
        commit=False,
        invalidate=False,
    )
    await db_session.refresh(schedule)
    assert schedule.status == "paused"

    observed_at = _now() + timedelta(days=3)
    again = await record_ordinary_reading_query(**query, observed_at=observed_at)
    assert again.id == first.id
    assert again.schedule_id == schedule.id
    await db_session.refresh(schedule)
    assert schedule.status == "active"
    assert schedule.due_at == observed_at + timedelta(hours=24)
    assert (
        schedule.fsrs_state,
        schedule.fsrs_step,
        schedule.fsrs_stability,
        schedule.fsrs_difficulty,
        schedule.last_review_at,
    ) == ("review", None, 8.25, 5.5, _now() - timedelta(days=1))


@pytest.mark.asyncio
async def test_reading_queue_uses_schedule_and_canonical_unit_availability(
    db_session, monkeypatch
):
    from app.models.orm import ReviewSchedule, SourceItemUnit
    from app.services.learning import review_workspace_service as workspace
    from app.services.learning.reading_review_service import (
        record_ordinary_reading_query,
    )

    monkeypatch.setattr(workspace, "utc_now", _now)
    await _add_reading_unit(db_session)
    enrolled = await record_ordinary_reading_query(
        learning_language="en",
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
    assert enrolled is not None
    schedule = await db_session.get(ReviewSchedule, enrolled.schedule_id)
    assert schedule is not None

    projection = await workspace.project_workspace(db_session, "u1", "reading")
    page = workspace.browse_page(projection, view="tasks")
    assert [task.item_id for task in page.items] == [enrolled.id]
    assert page.items[0].kind == "reading_target"
    assert page.items[0].due_at == schedule.due_at
    assert page.items[0].eligible is True
    assert page.entry_count == page.eligible_task_count == 1

    schedule.due_at = _now() + timedelta(hours=1)
    await db_session.flush()
    projection = await workspace.project_workspace(db_session, "u1", "reading")
    page = workspace.browse_page(projection, view="tasks")
    assert page.items == []
    assert page.entry_count == 1
    assert page.eligible_task_count == 0
    assert projection.entries[0].task.due_at == schedule.due_at
    assert projection.entries[0].task.eligible is False

    schedule.due_at = _now() - timedelta(minutes=1)
    unit = await db_session.scalar(
        select(SourceItemUnit).where(SourceItemUnit.source_id == "epub:book:0")
    )
    unit.status = "missing"
    await db_session.flush()

    projection = await workspace.project_workspace(db_session, "u1", "reading")
    page = workspace.browse_page(projection, view="tasks")
    assert page.items == []
    assert page.entry_count == page.eligible_task_count == 0
    assert projection.entries == []
    assert projection.units == {}
    await db_session.refresh(schedule)
    assert schedule.status == "active"
    assert schedule.due_at == _now() - timedelta(minutes=1)
