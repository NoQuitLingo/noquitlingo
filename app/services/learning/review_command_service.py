from datetime import timedelta
from typing import Callable

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.learning.review_schemas import (
    CompleteReviewRequest,
    CreateReviewRequest,
)
from app.models.orm import ReviewItem, ReviewLog, WordProficiency
from app.services.core.cache_service import cache_service
from app.services.learning.review_service import calculate_sm2


class ReviewItemNotFoundError(ValueError):
    pass


class ReviewHistoryNotFoundError(ValueError):
    pass


async def _bump_review_and_vocab_versions(user_id: str) -> None:
    await cache_service.bump_version("review", user_id)
    await cache_service.bump_version("vocab", user_id)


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


async def create_review_item_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: CreateReviewRequest,
) -> ReviewItem:
    normalized_items = []
    for raw in req.highlighted_items or []:
        if not isinstance(raw, str):
            continue
        normalized = " ".join(raw.strip().lower().split())
        if normalized:
            normalized_items.append(normalized)

    filtered_highlighted_items = list(dict.fromkeys(normalized_items))

    if filtered_highlighted_items:
        mastered_stmt = select(WordProficiency.word).where(
            WordProficiency.user_id == user_id,
            WordProficiency.status == "mastered",
            func.lower(WordProficiency.word).in_(set(filtered_highlighted_items)),
        )
        mastered_result = await db.execute(mastered_stmt)
        mastered_set = {
            (word or "").strip().lower()
            for (word,) in mastered_result.all()
            if (word or "").strip()
        }
        filtered_highlighted_items = [
            item for item in filtered_highlighted_items if item not in mastered_set
        ]

    stmt = (
        select(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .where(ReviewItem.source_id == req.source_id)
        .where(ReviewItem.sentence_index == req.sentence_index)
    )
    result = await db.execute(stmt)
    existing = result.scalar_one_or_none()

    if existing:
        if filtered_highlighted_items:
            current_items = set(existing.highlighted_items or [])
            current_items.update(filtered_highlighted_items)
            existing.highlighted_items = list(current_items)
            await db.commit()
            await _bump_review_and_vocab_versions(user_id)
        return existing

    now = utc_now()
    item = ReviewItem(
        user_id=user_id,
        source_id=req.source_id,
        sentence_index=req.sentence_index,
        sentence_text=req.sentence_text,
        highlighted_items=filtered_highlighted_items,
        difficulty_type=req.difficulty_type,
        easiness_factor=2.5,
        interval_days=1.0,
        repetition=0,
        next_review_at=now + timedelta(days=1),
    )
    db.add(item)

    try:
        await db.commit()
        await _bump_review_and_vocab_versions(user_id)
    except IntegrityError:
        await db.rollback()
        retry_stmt = (
            select(ReviewItem)
            .where(ReviewItem.user_id == user_id)
            .where(ReviewItem.source_id == req.source_id)
            .where(ReviewItem.sentence_index == req.sentence_index)
        )
        retry_result = await db.execute(retry_stmt)
        existing_after_conflict = retry_result.scalar_one_or_none()
        if existing_after_conflict:
            return existing_after_conflict
        raise

    await db.refresh(item)
    return item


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
