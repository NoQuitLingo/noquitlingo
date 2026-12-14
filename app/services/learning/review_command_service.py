from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.learning.review_schemas import CreateReviewRequest
from app.models.orm import (
    ReviewSchedule,
    ReviewTransition,
    SentenceReviewItem,
)
from app.services.core.cache_invalidation import invalidate_vocab_and_review
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.learning.lexical_item import canonicalize_unique_lexical_items
from app.models.learning.reading_target_review_orm import ReadingReviewTarget
from app.services.learning.reading_target_review_service import enroll_target
from app.services.learning.review_projection_service import (
    normalize_enrollment_reasons,
)
from app.services.learning.review_scheduling_service import (
    AcceptedRating,
    accept_due_rating,
    correct_latest_rating,
)

SENTENCE_RATING_MAPPER_VERSION = "sentence-rating-v1"
_SENTENCE_ACTION_RATINGS = {
    "forgot": "Again",
    "remembered": "Good",
    "easy": "Easy",
}


class SentenceReviewItemNotFoundError(ValueError):
    pass


class SentenceReviewHelpGateError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class SentenceReviewResult:
    item: SentenceReviewItem
    schedule: ReviewSchedule
    transition: ReviewTransition


def map_sentence_action_to_rating(action: str) -> str:
    try:
        return _SENTENCE_ACTION_RATINGS[action]
    except KeyError as exc:
        raise ValueError(f"Unsupported Sentence Review action: {action}") from exc


async def _bump_review_and_vocab_versions(user_id: str) -> None:
    await invalidate_vocab_and_review(user_id)


async def _record_local_review_mutation(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int | str,
    operation: str,
    request_payload: dict,
    response_payload: dict,
) -> None:
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="reading_review_target"
        if isinstance(item_id, str)
        else "sentence_review_item",
        entity_id=str(item_id),
        operation=operation,
        payload={"request": request_payload, "response": response_payload},
        commit=False,
    )


@dataclass(frozen=True, slots=True)
class TargetEnrollment:
    targets: tuple[ReadingReviewTarget, ...]
    schedule: ReviewSchedule

    @property
    def id(self) -> str:
        return self.targets[0].id


async def enroll_sentence_review_item(
    *,
    db: AsyncSession,
    user_id: str,
    learning_language: str,
    source_id: str,
    sentence_index: int,
    sentence_text: str,
    highlighted_items: list[str],
    difficulty_type: str,
    enrollment_reasons: list[str],
    enrolled_at: datetime,
) -> TargetEnrollment:
    """Expand ordinary Study evidence into independently scheduled targets."""
    if sentence_index < 0:
        raise ValueError("sentence_index must be non-negative")
    reasons = normalize_enrollment_reasons(enrollment_reasons)
    if not reasons:
        raise ValueError("At least one valid enrollment reason is required")
    identities = canonicalize_unique_lexical_items(highlighted_items, learning_language)
    candidates = [
        (identity.item_type, identity.canonical_text) for identity in identities
    ]
    if {"sentence_unclear", "explicit_sentence"}.intersection(reasons):
        candidates.append(("sentence", sentence_text))
    if not candidates:
        raise ValueError("Lookup enrollment requires a lexical target")
    targets = []
    for kind, text in sorted(candidates):
        targets.append(
            await enroll_target(
                db=db,
                user_id=user_id,
                learning_language=learning_language,
                source_id=source_id,
                sentence_index=sentence_index,
                sentence_text=sentence_text,
                kind=kind,
                text=text,
                enrolled_at=enrolled_at,
            )
        )
    schedule = await db.get(ReviewSchedule, targets[0].schedule_id)
    assert schedule is not None
    return TargetEnrollment(targets=tuple(targets), schedule=schedule)


async def create_sentence_review_item_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: CreateReviewRequest,
    enrolled_at: datetime | None = None,
) -> TargetEnrollment:
    try:
        item = await enroll_sentence_review_item(
            db=db,
            user_id=user_id,
            learning_language=req.learning_language,
            source_id=req.source_id,
            sentence_index=req.sentence_index,
            sentence_text=req.sentence_text,
            highlighted_items=req.highlighted_items,
            difficulty_type=req.difficulty_type,
            enrollment_reasons=[req.enrollment_reason],
            enrolled_at=enrolled_at or utc_now(),
        )
        await _record_local_review_mutation(
            db=db,
            user_id=user_id,
            item_id=item.id,
            operation="enroll",
            request_payload=req.model_dump(mode="json"),
            response_payload={
                "id": item.id,
                "due_at": item.schedule.due_at,
                "learning_language": req.learning_language,
            },
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise
    await _bump_review_and_vocab_versions(user_id)
    return item


async def _sentence_item_for_user(
    db: AsyncSession,
    *,
    user_id: str,
    item_id: int,
) -> SentenceReviewItem:
    item = (
        await db.execute(
            select(SentenceReviewItem)
            .where(SentenceReviewItem.id == item_id)
            .where(SentenceReviewItem.user_id == user_id)
        )
    ).scalar_one_or_none()
    if item is None:
        raise SentenceReviewItemNotFoundError("Sentence Review item not found")
    return item


def _sentence_result(
    item: SentenceReviewItem,
    accepted: AcceptedRating,
) -> SentenceReviewResult:
    return SentenceReviewResult(
        item=item,
        schedule=accepted.schedule,
        transition=accepted.transition,
    )


async def complete_sentence_review_command(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int,
    action: str,
    answered_at: datetime | None = None,
) -> SentenceReviewResult:
    try:
        item = await _sentence_item_for_user(db, user_id=user_id, item_id=item_id)
        accepted = await accept_due_rating(
            db=db,
            schedule_id=item.schedule_id,
            rating=map_sentence_action_to_rating(action),
            rating_mapper_version=SENTENCE_RATING_MAPPER_VERSION,
            answered_at=answered_at or utc_now(),
        )
        await _record_local_review_mutation(
            db=db,
            user_id=user_id,
            item_id=item.id,
            operation="complete",
            request_payload={"item_id": item_id, "action": action},
            response_payload={
                "item_id": item.id,
                "transition_id": accepted.transition.id,
                "action": action,
                "rating": accepted.transition.rating,
                "answered_at": accepted.transition.answered_at,
                "next_due_at": accepted.schedule.due_at,
                "corrected_at": accepted.transition.corrected_at,
            },
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise
    await _bump_review_and_vocab_versions(user_id)
    return _sentence_result(item, accepted)


def _validate_sentence_rating_change(current_rating: str, new_rating: str) -> None:
    if current_rating == "Again" and new_rating != "Again":
        raise SentenceReviewHelpGateError(
            "A forgotten answer cannot be upgraded after answer-revealing help"
        )


async def correct_sentence_review_command(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int,
    transition_id: int,
    action: str,
    corrected_at: datetime | None = None,
) -> SentenceReviewResult:
    try:
        item = await _sentence_item_for_user(db, user_id=user_id, item_id=item_id)
        accepted = await correct_latest_rating(
            db=db,
            schedule_id=item.schedule_id,
            transition_id=transition_id,
            rating=map_sentence_action_to_rating(action),
            rating_mapper_version=SENTENCE_RATING_MAPPER_VERSION,
            enrolled_at=item.enrolled_at,
            corrected_at=corrected_at or utc_now(),
            validate_change=_validate_sentence_rating_change,
        )
        await _record_local_review_mutation(
            db=db,
            user_id=user_id,
            item_id=item.id,
            operation="correct",
            request_payload={
                "item_id": item_id,
                "transition_id": transition_id,
                "action": action,
            },
            response_payload={
                "item_id": item.id,
                "transition_id": accepted.transition.id,
                "action": action,
                "rating": accepted.transition.rating,
                "answered_at": accepted.transition.answered_at,
                "next_due_at": accepted.schedule.due_at,
                "corrected_at": accepted.transition.corrected_at,
            },
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise
    await _bump_review_and_vocab_versions(user_id)
    return _sentence_result(item, accepted)
