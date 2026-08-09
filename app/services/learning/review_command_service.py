from datetime import datetime, timedelta
from typing import Callable

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.learning.review_schemas import (
    CompleteReviewRequest,
    CreateReviewRequest,
)
from app.models.orm import ReviewItem, ReviewLog
from app.services.core.cache_invalidation import invalidate_vocab_and_review
from app.services.learning.lexical_item import canonicalize_unique_lexical_items
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)
from app.services.learning.review_projection_service import (
    merge_enrollment_reasons,
    normalize_enrollment_reasons,
)
from app.services.learning.review_service import calculate_sm2


class ReviewItemNotFoundError(ValueError):
    pass


class ReviewHistoryNotFoundError(ValueError):
    pass


async def _bump_review_and_vocab_versions(user_id: str) -> None:
    await invalidate_vocab_and_review(user_id)


async def complete_review_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: CompleteReviewRequest,
    calculate_sm2_fn: Callable[..., dict] = calculate_sm2,
) -> ReviewItem:
    if req.quality not in (1, 2, 3, 5):
        raise ValueError("Quality must be 1, 2, 3, or 5")

    stmt = (
        select(ReviewItem)
        .where(ReviewItem.id == req.item_id)
        .where(ReviewItem.user_id == user_id)
    )
    result = await db.execute(stmt)
    item = result.scalar_one_or_none()
    if not item:
        raise ReviewItemNotFoundError("Review item not found")

    sm2_result = calculate_sm2_fn(
        quality=req.quality,
        ef=item.easiness_factor,
        interval=item.interval_days,
        repetition=item.repetition,
    )

    log = ReviewLog(
        review_item_id=item.id,
        quality=req.quality,
        interval_at_review=item.interval_days,
        duration_ms=req.duration_ms,
    )
    db.add(log)

    now = utc_now()
    item.easiness_factor = sm2_result["new_ef"]
    item.interval_days = sm2_result["new_interval"]
    item.repetition = sm2_result["new_repetition"]
    item.last_reviewed_at = now
    item.next_review_at = now + timedelta(days=sm2_result["new_interval"])

    await db.commit()
    await _bump_review_and_vocab_versions(user_id)
    return item


async def upsert_review_item_command(
    *,
    db: AsyncSession,
    user_id: str,
    source_id: str,
    sentence_index: int,
    sentence_text: str,
    highlighted_items: list[str],
    difficulty_type: str,
    enrollment_reasons: list[str],
    next_review_at: datetime,
) -> ReviewItem:
    incoming_reasons = normalize_enrollment_reasons(enrollment_reasons)
    if not incoming_reasons:
        raise ValueError("At least one valid enrollment reason is required")

    requested_identities = canonicalize_unique_lexical_items(highlighted_items)
    mastered_keys = await get_mastered_lexical_item_keys(db, user_id)
    filtered_highlighted_items = [
        identity.canonical_text
        for identity in requested_identities
        if identity.key not in mastered_keys
    ]

    stmt = (
        select(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .where(ReviewItem.source_id == source_id)
        .where(ReviewItem.sentence_index == sentence_index)
    )

    def merge_into_existing(existing: ReviewItem) -> bool:
        current_items = list(existing.highlighted_items or [])
        current_keys = {
            identity.key for identity in canonicalize_unique_lexical_items(current_items)
        }
        for identity in requested_identities:
            if identity.key in mastered_keys or identity.key in current_keys:
                continue
            current_items.append(identity.canonical_text)
            current_keys.add(identity.key)

        merged_reasons = merge_enrollment_reasons(
            existing.enrollment_reasons,
            incoming_reasons,
        )
        changed = (
            current_items != list(existing.highlighted_items or [])
            or merged_reasons != list(existing.enrollment_reasons or [])
        )
        if changed:
            existing.highlighted_items = current_items
            existing.enrollment_reasons = merged_reasons
        return changed

    result = await db.execute(stmt)
    existing = result.scalar_one_or_none()
    if existing:
        if merge_into_existing(existing):
            await db.commit()
            await _bump_review_and_vocab_versions(user_id)
        return existing

    item = ReviewItem(
        user_id=user_id,
        source_id=source_id,
        sentence_index=sentence_index,
        sentence_text=sentence_text,
        highlighted_items=filtered_highlighted_items,
        difficulty_type=difficulty_type,
        enrollment_reasons=incoming_reasons,
        easiness_factor=2.5,
        interval_days=1.0,
        repetition=0,
        next_review_at=next_review_at,
    )
    db.add(item)

    try:
        await db.commit()
        await _bump_review_and_vocab_versions(user_id)
    except IntegrityError:
        await db.rollback()
        retry_result = await db.execute(stmt)
        existing_after_conflict = retry_result.scalar_one_or_none()
        if existing_after_conflict is None:
            raise
        if merge_into_existing(existing_after_conflict):
            await db.commit()
            await _bump_review_and_vocab_versions(user_id)
        return existing_after_conflict

    await db.refresh(item)
    return item


async def create_review_item_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: CreateReviewRequest,
) -> ReviewItem:
    return await upsert_review_item_command(
        db=db,
        user_id=user_id,
        source_id=req.source_id,
        sentence_index=req.sentence_index,
        sentence_text=req.sentence_text,
        highlighted_items=req.highlighted_items,
        difficulty_type=req.difficulty_type,
        enrollment_reasons=[req.enrollment_reason],
        next_review_at=utc_now() + timedelta(days=1),
    )


async def undo_last_review_command(*, db: AsyncSession, user_id: str) -> ReviewItem:
    log_stmt = (
        select(ReviewLog)
        .join(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .order_by(ReviewLog.reviewed_at.desc())
        .limit(1)
    )
    result = await db.execute(log_stmt)
    latest_log = result.scalar_one_or_none()
    if not latest_log:
        raise ReviewHistoryNotFoundError("No review history found to undo")

    item = await db.get(ReviewItem, latest_log.review_item_id)
    if not item:
        raise ReviewItemNotFoundError("Reviewed item no longer exists")

    restored_interval = latest_log.interval_at_review
    item.interval_days = restored_interval

    if latest_log.quality >= 3:
        q = latest_log.quality
        delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)
        item.easiness_factor = max(1.3, item.easiness_factor - delta)

    history_stmt = (
        select(ReviewLog)
        .where(ReviewLog.review_item_id == item.id)
        .where(ReviewLog.id != latest_log.id)
        .order_by(ReviewLog.reviewed_at.desc())
    )
    history_result = await db.execute(history_stmt)
    history_logs = history_result.scalars().all()

    consecutive_success = 0
    prev_review_date = None
    if history_logs:
        prev_review_date = history_logs[0].reviewed_at
        for log in history_logs:
            if log.quality >= 3:
                consecutive_success += 1
            else:
                break

    item.repetition = consecutive_success
    item.last_reviewed_at = prev_review_date

    min_date_stmt = select(func.min(ReviewItem.next_review_at)).where(
        ReviewItem.user_id == user_id
    )
    min_date_result = await db.execute(min_date_stmt)
    earliest_date = min_date_result.scalar()

    now = utc_now()
    if earliest_date:
        item.next_review_at = earliest_date - timedelta(seconds=1)
    else:
        item.next_review_at = now

    await db.delete(latest_log)
    await db.commit()
    await _bump_review_and_vocab_versions(user_id)
    await db.refresh(item)
    return item
