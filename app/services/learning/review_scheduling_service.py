from __future__ import annotations

import random
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Callable, Iterable

from fsrs import Card, Rating, Scheduler, State
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.upsert import with_for_update_if_supported
from app.models.learning.review_scheduling_orm import ReviewSchedule, ReviewTransition


_FSRS_V1 = Scheduler(
    desired_retention=0.90,
    learning_steps=(),
    relearning_steps=(),
    enable_fuzzing=True,
)
_RATINGS = {
    "Again": Rating.Again,
    "Hard": Rating.Hard,
    "Good": Rating.Good,
    "Easy": Rating.Easy,
}
_STATES = {
    "learning": State.Learning,
    "review": State.Review,
    "relearning": State.Relearning,
}
SCHEDULER_VERSION = "fsrs-v1"
MIGRATION_FUZZ_SEED = 20260810


@dataclass(frozen=True, slots=True)
class ScheduleState:
    due_at: datetime
    last_review_at: datetime | None
    fsrs_state: str
    fsrs_step: int | None
    fsrs_stability: float | None
    fsrs_difficulty: float | None


@dataclass(frozen=True, slots=True)
class RatingEvent:
    rating: str
    answered_at: datetime
    sequence: int


@dataclass(frozen=True, slots=True)
class AcceptedRating:
    schedule: ReviewSchedule
    transition: ReviewTransition


class ScheduleNotFoundError(ValueError):
    pass


class ScheduleInactiveError(ValueError):
    pass


class ScheduleNotDueError(ValueError):
    pass


class TransitionNotFoundError(ValueError):
    pass


class TransitionNotLatestError(ValueError):
    pass


def _require_aware_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("Review scheduling requires a timezone-aware instant")
    return value.astimezone(UTC)


def _state_from_card(card: Card) -> ScheduleState:
    assert card.due is not None
    return ScheduleState(
        due_at=_require_aware_utc(card.due),
        last_review_at=(
            _require_aware_utc(card.last_review)
            if card.last_review is not None
            else None
        ),
        fsrs_state=card.state.name.lower(),
        fsrs_step=card.step,
        fsrs_stability=card.stability,
        fsrs_difficulty=card.difficulty,
    )


def _card_from_state(state: ScheduleState) -> Card:
    try:
        fsrs_state = _STATES[state.fsrs_state]
    except KeyError as exc:
        raise ValueError(f"Unsupported FSRS state: {state.fsrs_state}") from exc
    return Card(
        state=fsrs_state,
        step=state.fsrs_step,
        stability=state.fsrs_stability,
        difficulty=state.fsrs_difficulty,
        due=_require_aware_utc(state.due_at),
        last_review=(
            _require_aware_utc(state.last_review_at)
            if state.last_review_at is not None
            else None
        ),
    )


def _state_from_schedule(schedule: ReviewSchedule) -> ScheduleState:
    return ScheduleState(
        due_at=_require_aware_utc(schedule.due_at),
        last_review_at=(
            _require_aware_utc(schedule.last_review_at)
            if schedule.last_review_at is not None
            else None
        ),
        fsrs_state=schedule.fsrs_state,
        fsrs_step=schedule.fsrs_step,
        fsrs_stability=schedule.fsrs_stability,
        fsrs_difficulty=schedule.fsrs_difficulty,
    )


def _write_state(schedule: ReviewSchedule, state: ScheduleState) -> None:
    schedule.due_at = state.due_at
    schedule.last_review_at = state.last_review_at
    schedule.fsrs_state = state.fsrs_state
    schedule.fsrs_step = state.fsrs_step
    schedule.fsrs_stability = state.fsrs_stability
    schedule.fsrs_difficulty = state.fsrs_difficulty


def build_initial_schedule_state(*, enrolled_at: datetime) -> ScheduleState:
    enrolled_at = _require_aware_utc(enrolled_at)
    return _state_from_card(
        Card(
            state=State.Learning,
            step=0,
            stability=None,
            difficulty=None,
            due=enrolled_at + timedelta(hours=24),
            last_review=None,
        )
    )


def apply_rating_to_state(
    *,
    state: ScheduleState,
    rating: str,
    answered_at: datetime,
    fuzz_seed: int | None = None,
) -> ScheduleState:
    try:
        fsrs_rating = _RATINGS[rating]
    except KeyError as exc:
        raise ValueError(f"Unsupported Review Rating: {rating}") from exc
    previous_random_state = random.getstate() if fuzz_seed is not None else None
    if fuzz_seed is not None:
        random.seed(fuzz_seed)
    try:
        card, _review_log = _FSRS_V1.review_card(
            _card_from_state(state),
            fsrs_rating,
            review_datetime=_require_aware_utc(answered_at),
        )
        return _state_from_card(card)
    finally:
        if previous_random_state is not None:
            random.setstate(previous_random_state)


def replay_rating_history(
    *,
    enrolled_at: datetime,
    events: Iterable[RatingEvent],
    fuzz_seed: int | None = None,
) -> ScheduleState:
    ordered = sorted(
        events,
        key=lambda event: (_require_aware_utc(event.answered_at), event.sequence),
    )

    state = build_initial_schedule_state(enrolled_at=enrolled_at)
    for index, event in enumerate(ordered, start=1):
        state = apply_rating_to_state(
            state=state,
            rating=event.rating,
            answered_at=event.answered_at,
            fuzz_seed=(fuzz_seed + index if fuzz_seed is not None else None),
        )
    return state


def schedule_fuzz_seed(schedule_id: int) -> int:
    return MIGRATION_FUZZ_SEED + schedule_id * 100_000


async def lock_schedule(
    db: AsyncSession,
    schedule_id: int,
) -> ReviewSchedule:
    statement = with_for_update_if_supported(
        select(ReviewSchedule).where(ReviewSchedule.id == schedule_id),
        db,
    ).execution_options(populate_existing=True)
    result = await db.execute(statement)
    schedule = result.scalar_one_or_none()
    if schedule is None:
        raise ScheduleNotFoundError("Review schedule not found")
    return schedule


def require_due_schedule(
    schedule: ReviewSchedule,
    *,
    now: datetime,
) -> None:
    now = _require_aware_utc(now)
    if schedule.status != "active":
        raise ScheduleInactiveError("Review schedule is not active")
    if _require_aware_utc(schedule.due_at) > now:
        raise ScheduleNotDueError("Review schedule is not due")


def pause_schedule(schedule: ReviewSchedule) -> None:
    schedule.status = "paused"


def reactivate_schedule(
    schedule: ReviewSchedule,
    *,
    observed_at: datetime,
) -> None:
    schedule.status = "active"
    schedule.due_at = _require_aware_utc(observed_at) + timedelta(hours=24)


async def accept_rating_on_locked_schedule(
    *,
    db: AsyncSession,
    schedule: ReviewSchedule,
    rating: str,
    rating_mapper_version: str,
    answered_at: datetime,
    require_due: bool = True,
) -> AcceptedRating:
    """Apply one Rating after the caller has established schedule ownership."""
    answered_at = _require_aware_utc(answered_at)
    if require_due:
        require_due_schedule(schedule, now=answered_at)

    transition_count = await db.scalar(
        select(func.count())
        .select_from(ReviewTransition)
        .where(ReviewTransition.schedule_id == schedule.id)
    )
    state = apply_rating_to_state(
        state=_state_from_schedule(schedule),
        rating=rating,
        answered_at=answered_at,
        fuzz_seed=schedule_fuzz_seed(schedule.id) + int(transition_count or 0) + 1,
    )
    _write_state(schedule, state)
    transition = ReviewTransition(
        schedule_id=schedule.id,
        rating=rating,
        answered_at=answered_at,
        rating_mapper_version=rating_mapper_version,
        scheduler_version=SCHEDULER_VERSION,
    )
    db.add(transition)
    await db.flush()
    return AcceptedRating(schedule=schedule, transition=transition)


async def create_schedule(
    *, db: AsyncSession, enrolled_at: datetime, status: str = "active"
) -> ReviewSchedule:
    state = build_initial_schedule_state(enrolled_at=enrolled_at)
    schedule = ReviewSchedule(status=status, due_at=state.due_at, fsrs_state="learning")
    _write_state(schedule, state)
    db.add(schedule)
    await db.flush()
    return schedule


async def accept_due_rating(
    *,
    db: AsyncSession,
    schedule_id: int,
    rating: str,
    rating_mapper_version: str,
    answered_at: datetime,
) -> AcceptedRating:
    answered_at = _require_aware_utc(answered_at)
    schedule = await lock_schedule(db, schedule_id)
    return await accept_rating_on_locked_schedule(
        db=db,
        schedule=schedule,
        rating=rating,
        rating_mapper_version=rating_mapper_version,
        answered_at=answered_at,
    )


async def correct_latest_rating(
    *,
    db: AsyncSession,
    schedule_id: int,
    transition_id: int,
    rating: str,
    rating_mapper_version: str,
    enrolled_at: datetime,
    corrected_at: datetime,
    validate_change: Callable[[str, str], None] | None = None,
) -> AcceptedRating:
    schedule = await lock_schedule(db, schedule_id)
    if schedule.status != "active":
        raise ScheduleInactiveError("Review schedule is not active")

    transitions = list(
        (
            await db.scalars(
                select(ReviewTransition)
                .where(ReviewTransition.schedule_id == schedule_id)
                .order_by(
                    ReviewTransition.answered_at.asc(),
                    ReviewTransition.id.asc(),
                )
            )
        ).all()
    )
    if not transitions:
        raise TransitionNotFoundError("Review transition not found")
    latest = transitions[-1]
    if latest.id != transition_id:
        raise TransitionNotLatestError(
            "Only the latest Sentence Review answer can be corrected"
        )
    if latest.rating == rating:
        return AcceptedRating(schedule=schedule, transition=latest)

    if rating not in _RATINGS:
        raise ValueError(f"Unsupported Review Rating: {rating}")
    if validate_change is not None:
        validate_change(latest.rating, rating)
    latest.rating = rating
    latest.rating_mapper_version = rating_mapper_version
    latest.corrected_at = _require_aware_utc(corrected_at)
    state = replay_rating_history(
        enrolled_at=enrolled_at,
        events=[
            RatingEvent(
                rating=transition.rating,
                answered_at=transition.answered_at,
                sequence=transition.id,
            )
            for transition in transitions
        ],
        fuzz_seed=schedule_fuzz_seed(schedule_id),
    )
    _write_state(schedule, state)
    await db.flush()
    return AcceptedRating(schedule=schedule, transition=latest)
