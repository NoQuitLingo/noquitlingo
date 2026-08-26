from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.db.upsert import with_for_update_if_supported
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
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)
from app.services.learning.review_projection_service import (
    merge_enrollment_reasons,
    normalize_enrollment_reasons,
)
from app.services.learning.review_scheduling_service import (
    AcceptedRating,
    accept_due_rating,
    correct_latest_rating,
    create_schedule,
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
    item_id: int,
    operation: str,
    request_payload: dict,
    response_payload: dict,
) -> None:
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="sentence_review_item",
        entity_id=str(item_id),
        operation=operation,
        payload={"request": request_payload, "response": response_payload},
        commit=False,
    )


async def enroll_sentence_review_item(
    *,
    db: AsyncSession,
    user_id: str,
    source_id: str,
    sentence_index: int,
    sentence_text: str,
    highlighted_items: list[str],
    difficulty_type: str,
    enrollment_reasons: list[str],
    enrolled_at: datetime,
) -> SentenceReviewItem:
    """Enroll once or merge Sentence-owned evidence without rescheduling."""
    if sentence_index < 0:
        raise ValueError("sentence_index must be non-negative")

    incoming_reasons = normalize_enrollment_reasons(enrollment_reasons)
    if not incoming_reasons:
        raise ValueError("At least one valid enrollment reason is required")

    requested_identities = canonicalize_unique_lexical_items(highlighted_items)
    mastered_keys = await get_mastered_lexical_item_keys(db, user_id)
    filtered_items = [
        identity.canonical_text
        for identity in requested_identities
        if identity.key not in mastered_keys
    ]
    statement = with_for_update_if_supported(
        select(SentenceReviewItem)
        .where(SentenceReviewItem.user_id == user_id)
        .where(SentenceReviewItem.source_id == source_id)
        .where(SentenceReviewItem.sentence_index == sentence_index),
        db,
        of=SentenceReviewItem,
    ).execution_options(populate_existing=True)

    def merge(existing: SentenceReviewItem) -> None:
        current_items = list(existing.highlighted_items or [])
        current_keys = {
            identity.key
            for identity in canonicalize_unique_lexical_items(current_items)
        }
        for identity in requested_identities:
            if identity.key in mastered_keys or identity.key in current_keys:
                continue
            current_items.append(identity.canonical_text)
            current_keys.add(identity.key)
        existing.highlighted_items = current_items
        existing.enrollment_reasons = merge_enrollment_reasons(
            existing.enrollment_reasons,
            incoming_reasons,
        )

    existing = (await db.execute(statement)).scalar_one_or_none()
    if existing is not None:
        merge(existing)
        await db.flush()
        return existing

    try:
        async with db.begin_nested():
            schedule = await create_schedule(db=db, enrolled_at=enrolled_at)
            item = SentenceReviewItem(
                schedule=schedule,
                user_id=user_id,
                source_id=source_id,
                sentence_index=sentence_index,
                sentence_text=sentence_text,
                highlighted_items=filtered_items,
                difficulty_type=difficulty_type,
                enrollment_reasons=incoming_reasons,
                enrolled_at=enrolled_at,
            )
            db.add(item)
            await db.flush()
        return item
    except IntegrityError:
        existing = (await db.execute(statement)).scalar_one_or_none()
        if existing is None:
            raise
        merge(existing)
        await db.flush()
        return existing


async def create_sentence_review_item_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: CreateReviewRequest,
    enrolled_at: datetime | None = None,
) -> SentenceReviewItem:
    try:
        item = await enroll_sentence_review_item(
            db=db,
            user_id=user_id,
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
            response_payload={"id": item.id, "due_at": item.schedule.due_at},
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
