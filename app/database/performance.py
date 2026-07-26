"""
Simplified Performance Dashboard Data.
Only provides: reading stats, study time (Sentence Study + Reading), and memory curve.
"""

from typing import Dict, Any
from datetime import datetime, timedelta, timezone as dt_timezone
import math
import logging
from sqlalchemy import select, func, case, and_
from sqlalchemy.ext.asyncio import AsyncSession
from contextlib import asynccontextmanager


from app.database.core import AsyncSessionLocal
from app.database.performance_aggregations import (
    fetch_daily_study_data,
    fetch_overall_totals,
)
from app.models.orm import ReviewLog, ReviewItem

logger = logging.getLogger(__name__)


@asynccontextmanager
async def _get_session(db: AsyncSession | None = None):
    if db is not None:
        yield db
        return

    async with AsyncSessionLocal() as session:
        yield session


async def get_performance_data(
    days: int = 30,
    user_id: str = "default_user",
    db: AsyncSession | None = None,
) -> Dict[str, Any]:
    """
    Get simplified performance data for dashboard.
    Returns: study time, reading stats, and memory curve data.
    """
    async with _get_session(db) as session:
        try:
            cutoff = datetime.now(dt_timezone.utc) - timedelta(days=days)
            totals = await fetch_overall_totals(
                session=session,
                cutoff=cutoff,
                user_id=user_id,
            )

            sentence_seconds = totals["sentence_seconds"]
            sentence_words = totals["sentence_words"]
            sentence_articles = totals["sentence_articles"]
            reading_seconds = totals["reading_seconds"]
            reading_words = totals["reading_words"]
            reading_active_days = totals["reading_active_days"]
            reading_articles = totals["reading_articles"]
            voice_seconds = totals["voice_seconds"]
            review_seconds = totals["review_seconds"]
            podcast_seconds = totals["podcast_seconds"]
            visual_reading_seconds = totals.get("visual_reading_seconds", 0)
            youtube_seconds = totals.get("youtube_seconds", 0)
            visual_reading_pages = totals.get("visual_reading_pages", 0)
            visual_reading_sources = totals.get("visual_reading_sources", 0)

            total_study_seconds = (
                sentence_seconds
                + reading_seconds
                + voice_seconds
                + review_seconds
                + podcast_seconds
                + visual_reading_seconds
                + youtube_seconds
            )

            return {
                "study_time": {
                    "total_seconds": total_study_seconds,
                    "total_minutes": round(total_study_seconds / 60),
                    "breakdown": {
                        "sentence_study": sentence_seconds,
                        "reading": reading_seconds,
                        "voice": voice_seconds,
                        "review": review_seconds,
                        "podcast": podcast_seconds,
                        "visual_reading": visual_reading_seconds,
                        "youtube": youtube_seconds,
                    },
                },
                "reading_stats": {
                    "total_words": reading_words + sentence_words,
                    "sessions_count": reading_active_days,
                    "articles_count": reading_articles + sentence_articles,
                    "breakdown": {
                        "reading_mode": reading_words,
                        "sentence_study": sentence_words,
                        "visual_reading_seconds": visual_reading_seconds,
                        "visual_reading_pages": visual_reading_pages,
                        "visual_reading_sources": visual_reading_sources,
                    },
                },
            }

        except Exception:
            logger.exception("DB Error get_performance_data")
            return {
                "study_time": {"total_seconds": 0, "total_minutes": 0, "breakdown": {}},
                "reading_stats": {
                    "total_words": 0,
                    "sessions_count": 0,
                    "articles_count": 0,
                },
            }


async def get_daily_study_time(
    days: int = 30,
    user_id: str = "default_user",
    timezone: str = "UTC",
    granularity: str = "day",
    db: AsyncSession | None = None,
) -> Dict[str, Any]:
    """
    Get daily study time breakdown for the last N days.
    Groups by day and mode (sentence study, reading, voice).

    Args:
        days: Number of days to look back
        user_id: User identifier for filtering
        timezone: IANA timezone string (e.g., 'Asia/Shanghai', 'America/New_York')
                  for correct daily grouping. Without this, early morning sessions
                  would be incorrectly attributed to the previous UTC day.
    """
    async with _get_session(db) as session:
        try:
            cutoff = datetime.now(dt_timezone.utc) - timedelta(days=days)
            payload = await fetch_daily_study_data(
                session=session,
                cutoff=cutoff,
                user_id=user_id,
                timezone=timezone,
                granularity=granularity,
            )
            daily_data = payload["daily"]
            meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
            meta["db_error"] = False
            return {
                "daily": daily_data,
                "total_seconds": sum(d["total"] for d in daily_data),
                "podcast_channels": payload["podcast_channels"],
                "meta": meta,
            }

        except Exception:
            logger.exception("DB Error get_daily_study_time")
            return {
                "daily": [],
                "total_seconds": 0,
                "podcast_channels": [],
                "meta": {"db_error": True},
            }


async def get_memory_curve_data(
    user_id: str = "default_user", db: AsyncSession | None = None
) -> Dict[str, Any]:
    """
    Calculate retention rate at different time intervals using SM-2 review logs.
    Compares actual user performance vs theoretical Ebbinghaus curve.

    Uses ReviewLog data from the SM-2 spaced repetition system for accurate tracking.
    """

    async with _get_session(db) as session:
        try:
            # Time buckets and their interval ranges
            # Bucket name -> (min_interval, max_interval)
            # SM-2 Optimized Buckets:
            # SM-2 intervals: 1 → 6 → ~15 → ~37 days
            # Bucket boundaries designed to capture each SM-2 stage
            bucket_ranges = {
                1: (0, 3),  # Day 1: First review (interval=1)
                6: (3, 10),  # Day 6: Second review (interval=6)
                15: (10, 25),  # Day 15: Third review (interval≈15)
                40: (25, 60),  # Day 40: Fourth+ review (interval≈37+)
            }

            # ⚡ OPTIMIZATION: Use database aggregation instead of fetching all logs.
            # This reduces data transfer and leverages DB engine for counting.

            selections = []
            sorted_days = sorted(bucket_ranges.keys())

            for day in sorted_days:
                min_int, max_int = bucket_ranges[day]
                bucket_cond = and_(
                    ReviewLog.interval_at_review >= min_int,
                    ReviewLog.interval_at_review < max_int,
                )
                # Count Total in bucket
                selections.append(func.count(case((bucket_cond, 1), else_=None)))
                # Count Success in bucket (quality >= 3)
                selections.append(
                    func.count(
                        case((and_(bucket_cond, ReviewLog.quality >= 3), 1), else_=None)
                    )
                )

            stmt = (
                select(*selections)
                .join(ReviewItem)
                .where(ReviewItem.user_id == user_id)
                .where(ReviewLog.interval_at_review < 60)
            )

            result = await session.execute(stmt)
            row = result.one()

            actual_curve = []
            total_reviews = 0
            successful_reviews = 0

            for i, day in enumerate(sorted_days):
                total_idx = i * 2
                success_idx = i * 2 + 1

                count = row[total_idx] or 0
                success = row[success_idx] or 0

                if count > 0:
                    retention = success / count
                    total_reviews += count
                    successful_reviews += success
                else:
                    retention = None

                actual_curve.append(
                    {
                        "day": day,
                        "retention": round(retention, 2)
                        if retention is not None
                        else None,
                        "sample_size": count,
                    }
                )

            # Ebbinghaus theoretical curve: R = e^(-t/S) where S is stability
            # Using S = 10 as a reasonable default
            S = 10
            ebbinghaus_curve = [
                {"day": day, "retention": round(math.exp(-day / S), 2)}
                for day in [1, 6, 15, 40]  # Match SM-2 bucket days
            ]

            return {
                "actual": actual_curve,
                "ebbinghaus": ebbinghaus_curve,
                "total_words_analyzed": total_reviews,
                "successful_recalls": successful_reviews,
            }

        except Exception:
            logger.exception("DB Error get_memory_curve_data")
            return {"actual": [], "ebbinghaus": [], "total_words_analyzed": 0}
