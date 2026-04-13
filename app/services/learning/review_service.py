from datetime import timedelta
import math
from typing import Any, Dict, List

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import ReviewItem, ReviewLog
from app.models.learning.review_schemas import (
    MemoryCurveDebugBucket,
    MemoryCurveDebugLog,
    MemoryCurveDebugResponse,
    ReviewScheduleItem,
    ReviewScheduleResponse,
)


def calculate_sm2(
    quality: int, ef: float, interval: float, repetition: int
) -> Dict[str, Any]:
    """SM-2 algorithm implementation (matching original SuperMemo 2 behavior)."""
    if quality < 3:
        new_repetition = 0
        new_interval = 1.0
        new_ef = ef
    else:
        new_ef = ef + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02))
        new_ef = max(1.3, new_ef)

        new_repetition = repetition + 1
        if new_repetition == 1:
            new_interval = 1.0
        elif new_repetition == 2:
            new_interval = 6.0
        else:
            new_interval = interval * new_ef

    return {
        "new_ef": round(new_ef, 2),
        "new_interval": round(new_interval, 1),
        "new_repetition": new_repetition,
    }


def calculate_theoretical_retention(days: int, stability: float = 10.0) -> float:
    """Calculate theoretical Ebbinghaus retention rate: R(t) = e^(-t/S)."""
    return math.exp(-days / stability)


async def build_review_schedule_debug(
    db: AsyncSession,
    user_id: str,
    days: int = 14,
) -> ReviewScheduleResponse:
    now = utc_now()
    end_date = now + timedelta(days=days)

    stmt = (
        select(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .where(ReviewItem.next_review_at <= end_date)
        .order_by(ReviewItem.next_review_at.asc())
    )

    result = await db.execute(stmt)
    items = result.scalars().all()

    item_ids = [item.id for item in items]
    logs_map = {}
    if item_ids:
        log_stmt = (
            select(ReviewLog)
            .where(ReviewLog.review_item_id.in_(item_ids))
            .order_by(ReviewLog.reviewed_at.desc())
        )
        log_result = await db.execute(log_stmt)
        all_logs = log_result.scalars().all()

        for log in all_logs:
            if log.review_item_id not in logs_map:
                logs_map[log.review_item_id] = log

    schedule: Dict[str, List[ReviewScheduleItem]] = {}
    for item in items:
        due_date = item.next_review_at.strftime("%Y-%m-%d")
        if due_date not in schedule:
            schedule[due_date] = []

        last_log = logs_map.get(item.id)
        last_review_info = None
        if last_log:
            last_review_info = {
                "date": last_log.reviewed_at.isoformat(),
                "quality": last_log.quality,
                "duration_ms": last_log.duration_ms,
                "interval_before": last_log.interval_at_review,
            }

        schedule[due_date].append(
            ReviewScheduleItem(
                id=item.id,
                text=item.sentence_text,
                next_review_at=item.next_review_at,
                ef=item.easiness_factor,
                interval=item.interval_days,
                repetition=item.repetition,
                last_review=last_review_info,
            )
        )

    return ReviewScheduleResponse(schedule=schedule)


async def build_memory_curve_debug(
    db: AsyncSession,
    user_id: str,
    limit: int = 100,
) -> MemoryCurveDebugResponse:
    bucket_ranges = {
        1: (0, 3),
        6: (3, 10),
        15: (10, 25),
        40: (25, 60),
    }

    total_stmt = (
        select(func.count())
        .select_from(ReviewLog)
        .join(ReviewItem)
        .where(ReviewItem.user_id == user_id)
    )
    total_result = await db.execute(total_stmt)
    total_logs = total_result.scalar() or 0

    interval_dist_stmt = (
        select(ReviewLog.interval_at_review, func.count().label("count"))
        .join(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .group_by(ReviewLog.interval_at_review)
        .order_by(ReviewLog.interval_at_review)
    )
    dist_result = await db.execute(interval_dist_stmt)
    dist_rows = dist_result.all()

    interval_distribution = {}
    for row in dist_rows:
        interval_val = row.interval_at_review
        count = row.count
        if interval_val < 3:
            key = "0-3 days"
        elif interval_val < 10:
            key = "3-10 days"
        elif interval_val < 25:
            key = "10-25 days"
        elif interval_val < 60:
            key = "25-60 days"
        else:
            key = "60+ days"
        interval_distribution[key] = interval_distribution.get(key, 0) + count

    buckets = []
    sorted_days = sorted(bucket_ranges.keys())

    for day in sorted_days:
        min_int, max_int = bucket_ranges[day]
        bucket_stmt = (
            select(
                func.count().label("total"),
                func.count(case((ReviewLog.quality >= 3, 1), else_=None)).label(
                    "success"
                ),
            )
            .select_from(ReviewLog)
            .join(ReviewItem)
            .where(ReviewItem.user_id == user_id)
            .where(ReviewLog.interval_at_review >= min_int)
            .where(ReviewLog.interval_at_review < max_int)
        )
        bucket_result = await db.execute(bucket_stmt)
        bucket_row = bucket_result.one()

        sample_size = bucket_row.total or 0
        success_count = bucket_row.success or 0
        retention_rate = (
            round(success_count / sample_size, 2) if sample_size > 0 else None
        )

        buckets.append(
            MemoryCurveDebugBucket(
                day=day,
                interval_range=f"{min_int}-{max_int}",
                sample_size=sample_size,
                success_count=success_count,
                retention_rate=retention_rate,
            )
        )

    logs_stmt = (
        select(ReviewLog, ReviewItem.sentence_text)
        .join(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .order_by(ReviewLog.reviewed_at.desc())
        .limit(limit)
    )
    logs_result = await db.execute(logs_stmt)
    logs_rows = logs_result.all()

    recent_logs = []
    for row in logs_rows:
        log = row[0]
        sentence = row[1]
        recent_logs.append(
            MemoryCurveDebugLog(
                id=log.id,
                review_item_id=log.review_item_id,
                interval_at_review=log.interval_at_review,
                quality=log.quality,
                reviewed_at=log.reviewed_at.isoformat(),
                duration_ms=log.duration_ms,
                sentence_preview=sentence[:50] + "..."
                if sentence and len(sentence) > 50
                else sentence,
            )
        )

    avg_quality_stmt = (
        select(func.avg(ReviewLog.quality))
        .join(ReviewItem)
        .where(ReviewItem.user_id == user_id)
    )
    avg_result = await db.execute(avg_quality_stmt)
    avg_quality = avg_result.scalar()

    summary = {
        "total_logs": total_logs,
        "avg_quality": round(avg_quality, 2) if avg_quality else None,
        "buckets_with_data": sum(1 for bucket in buckets if bucket.sample_size > 0),
        "total_buckets": len(buckets),
        "explanation": (
            "Memory curve uses interval_at_review to bucket reviews. "
            "Buckets are SM-2 aligned: Day 1 (0-3), Day 6 (3-10), Day 15 (10-25), Day 40 (25-60). "
            "Later buckets have data after successful reviews increase the interval."
        ),
    }

    return MemoryCurveDebugResponse(
        total_logs=total_logs,
        interval_distribution=interval_distribution,
        buckets=buckets,
        recent_logs=recent_logs,
        summary=summary,
    )
