from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.models.orm import ReviewSchedule, ReviewTransition
from app.services.learning.review_scheduling_service import (
    RatingEvent,
    accept_due_rating,
    apply_rating_to_state,
    build_initial_schedule_state,
    correct_latest_rating,
    create_schedule,
    replay_rating_history,
)


def test_enrollment_creates_learning_schedule_due_in_exactly_24_hours():
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)

    state = build_initial_schedule_state(enrolled_at=enrolled_at)

    assert state.due_at == enrolled_at + timedelta(hours=24)
    assert state.last_review_at is None
    assert state.fsrs_state == "learning"
    assert state.fsrs_step == 0
    assert state.fsrs_stability is None
    assert state.fsrs_difficulty is None


@pytest.mark.parametrize("rating", ["Again", "Hard", "Good", "Easy"])
def test_due_answer_applies_each_semantic_rating_at_the_server_instant(rating: str):
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)
    answered_at = enrolled_at + timedelta(hours=24)
    initial = build_initial_schedule_state(enrolled_at=enrolled_at)

    reviewed = apply_rating_to_state(
        state=initial,
        rating=rating,
        answered_at=answered_at,
    )

    assert reviewed.last_review_at == answered_at
    assert reviewed.due_at > answered_at
    assert reviewed.fsrs_state == "review"
    assert reviewed.fsrs_step is None
    assert reviewed.fsrs_stability is not None
    assert reviewed.fsrs_difficulty is not None


def test_history_replay_is_ordered_and_repeatable_with_the_migration_seed():
    enrolled_at = datetime(2026, 1, 1, tzinfo=UTC)
    events = [
        RatingEvent("Good", datetime(2026, 1, 12, tzinfo=UTC), sequence=30),
        RatingEvent("Good", datetime(2026, 1, 2, tzinfo=UTC), sequence=10),
        RatingEvent("Hard", datetime(2026, 1, 5, tzinfo=UTC), sequence=20),
    ]

    first = replay_rating_history(
        enrolled_at=enrolled_at,
        events=events,
        fuzz_seed=20260810,
    )
    second = replay_rating_history(
        enrolled_at=enrolled_at,
        events=reversed(events),
        fuzz_seed=20260810,
    )

    assert first == second
    assert first.last_review_at == datetime(2026, 1, 12, tzinfo=UTC)
    assert first.due_at > first.last_review_at


@pytest.mark.asyncio
async def test_due_rating_persists_one_transition_and_updates_current_schedule(
    db_session,
):
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)
    schedule = await create_schedule(db=db_session, enrolled_at=enrolled_at)

    accepted = await accept_due_rating(
        db=db_session,
        schedule_id=schedule.id,
        rating="Good",
        rating_mapper_version="sentence-rating-v1",
        answered_at=enrolled_at + timedelta(hours=24),
    )

    transition_count = await db_session.scalar(
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == schedule.id)
    )
    persisted = await db_session.get(ReviewSchedule, schedule.id)

    assert transition_count == 1
    assert accepted.transition.rating == "Good"
    assert accepted.transition.scheduler_version == "fsrs-v1"
    assert persisted is not None
    assert persisted.last_review_at == enrolled_at + timedelta(hours=24)
    assert persisted.due_at == accepted.schedule.due_at


@pytest.mark.asyncio
async def test_latest_rating_correction_updates_the_same_transition_idempotently(
    db_session,
):
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)
    answered_at = enrolled_at + timedelta(hours=24)
    corrected_at = answered_at + timedelta(seconds=10)
    schedule = await create_schedule(db=db_session, enrolled_at=enrolled_at)
    accepted = await accept_due_rating(
        db=db_session,
        schedule_id=schedule.id,
        rating="Good",
        rating_mapper_version="sentence-rating-v1",
        answered_at=answered_at,
    )

    corrected = await correct_latest_rating(
        db=db_session,
        schedule_id=schedule.id,
        transition_id=accepted.transition.id,
        rating="Easy",
        rating_mapper_version="sentence-rating-v1",
        enrolled_at=enrolled_at,
        corrected_at=corrected_at,
    )
    first_due_at = corrected.schedule.due_at
    repeated = await correct_latest_rating(
        db=db_session,
        schedule_id=schedule.id,
        transition_id=accepted.transition.id,
        rating="Easy",
        rating_mapper_version="sentence-rating-v1",
        enrolled_at=enrolled_at,
        corrected_at=corrected_at + timedelta(seconds=10),
    )

    transition_count = await db_session.scalar(
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == schedule.id)
    )
    assert transition_count == 1
    assert corrected.transition.id == accepted.transition.id
    assert corrected.transition.rating == "Easy"
    assert corrected.transition.corrected_at == corrected_at
    assert repeated.transition.corrected_at == corrected_at
    assert repeated.schedule.due_at == first_due_at
