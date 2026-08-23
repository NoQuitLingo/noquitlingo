"""
Simplified Performance Dashboard Data.
Only provides factual reading stats and study time.
"""

from typing import Dict, Any
from datetime import datetime, timedelta, timezone as dt_timezone
import logging
from sqlalchemy.ext.asyncio import AsyncSession
from contextlib import asynccontextmanager


from app.database.core import AsyncSessionLocal
from app.database.performance_aggregations import (
    fetch_daily_study_data,
    fetch_overall_totals,
)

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
            sentence_review_seconds = totals.get("sentence_review_seconds")
            if sentence_review_seconds is None:
                sentence_review_seconds = totals.get("review_seconds", 0)
            article_review_seconds = totals.get("article_review_seconds", 0)
            review_seconds = sentence_review_seconds + article_review_seconds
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
                        "sentence_review": sentence_review_seconds,
                        "article_review": article_review_seconds,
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
                "study_time": {
                    "total_seconds": 0,
                    "total_minutes": 0,
                    "breakdown": {
                        "sentence_study": 0,
                        "reading": 0,
                        "voice": 0,
                        "sentence_review": 0,
                        "article_review": 0,
                        "review": 0,
                        "podcast": 0,
                        "visual_reading": 0,
                        "youtube": 0,
                    },
                },
                "reading_stats": {
                    "total_words": 0,
                    "sessions_count": 0,
                    "articles_count": 0,
                    "breakdown": {
                        "reading_mode": 0,
                        "sentence_study": 0,
                        "visual_reading_seconds": 0,
                        "visual_reading_pages": 0,
                        "visual_reading_sources": 0,
                    },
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
