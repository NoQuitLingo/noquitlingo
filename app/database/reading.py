from typing import Dict, Any, Optional
import logging
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession
from contextlib import asynccontextmanager

from app.database.core import AsyncSessionLocal, VocabLearningLog
from app.models.orm import ContentActivityDaily, ContentProgress

logger = logging.getLogger(__name__)

@asynccontextmanager
async def _get_session(db: Optional[AsyncSession] = None):
    if db is not None:
        yield db
        return

    async with AsyncSessionLocal() as session:
        yield session


async def get_reading_stats(
    user_id: str, db: Optional[AsyncSession] = None
) -> Dict[str, Any]:
    """
    Calculate reading statistics.
    Uses context_sentence word count as proxy for words read.
    """
    async with _get_session(db) as session:
        try:
            # Get all learning logs with context sentences
            stmt = select(VocabLearningLog).where(
                VocabLearningLog.user_id == user_id,
                VocabLearningLog.context_sentence.isnot(None),
            )
            result = await session.execute(stmt)
            logs = result.scalars().all()

            # Calculate total words from context sentences
            total_words = 0
            for log in logs:
                if log.context_sentence:
                    # Simple word count
                    total_words += len(log.context_sentence.split())

            # Count distinct articles (by source_id for epub/rss)
            articles_stmt = select(
                func.count(func.distinct(VocabLearningLog.source_id))
            ).where(
                VocabLearningLog.user_id == user_id,
                VocabLearningLog.source_type.in_(["epub", "rss"]),
            )
            articles_res = await session.execute(articles_stmt)
            articles_count = articles_res.scalar() or 0

            # Sessions count (distinct dates)
            sessions_stmt = select(
                func.count(func.distinct(func.date(VocabLearningLog.created_at)))
            ).where(VocabLearningLog.user_id == user_id)
            sessions_res = await session.execute(sessions_stmt)
            sessions_count = sessions_res.scalar() or 1  # Avoid division by zero

            avg_words_per_session = (
                round(total_words / sessions_count) if sessions_count > 0 else 0
            )

            return {
                "total_words_read": total_words,
                "articles_count": articles_count,
                "sessions_count": sessions_count,
                "avg_words_per_session": avg_words_per_session,
            }

        except Exception:
            logger.exception("DB Error get_reading_stats")
            return {
                "total_words_read": 0,
                "articles_count": 0,
                "sessions_count": 0,
                "avg_words_per_session": 0,
            }
async def get_reading_stats_v2(
    user_id: str, db: Optional[AsyncSession] = None
) -> Dict[str, Any]:
    """Get reading statistics from content activity/progress state."""
    async with _get_session(db) as session:
        try:
            stmt = select(
                func.coalesce(func.sum(ContentActivityDaily.active_seconds), 0),
                func.count(func.distinct(ContentActivityDaily.local_date)),
                func.count(func.distinct(ContentActivityDaily.source_id)),
            ).where(
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.source_type == "epub",
                ContentActivityDaily.mode == "reading",
            )
            result = await session.execute(stmt)
            row = result.first()
            row_values = row if row is not None else (0, 0, 0)

            active_seconds = row_values[0] or 0
            active_days = row_values[1] or 0
            active_sources = row_values[2] or 0

            completed_stmt = select(func.count()).where(
                ContentProgress.user_id == user_id,
                ContentProgress.source_type == "epub",
            )
            completed_result = await session.execute(completed_stmt)
            progress_units = completed_result.scalar() or 0

            return {
                "total_words_read": 0,
                "articles_count": active_sources,
                "sessions_count": active_days,
                "avg_words_per_session": 0,
                "total_active_seconds": active_seconds,
                "progress_units": progress_units,
                "data_source": "content_activity",
            }

        except Exception:
            logger.exception("DB Error get_reading_stats_v2")
            return {
                "total_words_read": 0,
                "articles_count": 0,
                "sessions_count": 0,
                "avg_words_per_session": 0,
                "data_source": "error",
            }
