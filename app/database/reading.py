from typing import Dict, Any, Optional
import logging
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession
from contextlib import asynccontextmanager

from app.database.core import AsyncSessionLocal, VocabLearningLog
from app.language_core import (
    DEFAULT_LEARNING_LANGUAGE,
    LANGUAGE_NAMES,
    LearningLanguage,
    count_words,
)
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
    user_id: str,
    db: Optional[AsyncSession] = None,
    *,
    learning_language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) -> Dict[str, Any]:
    """Estimate reading volume from one language's explicit lookup contexts."""
    if learning_language not in LANGUAGE_NAMES:
        raise ValueError("unsupported_language")
    scope = (
        VocabLearningLog.user_id == user_id,
        VocabLearningLog.learning_language == learning_language,
    )
    async with _get_session(db) as session:
        try:
            stmt = select(VocabLearningLog.context_sentence).where(
                *scope,
                VocabLearningLog.context_sentence.isnot(None),
            )
            result = await session.execute(stmt)
            total_words = sum(
                count_words(sentence, learning_language)
                for sentence in result.scalars().all()
                if sentence
            )

            # Count distinct articles (by source_id for epub/rss)
            articles_stmt = select(
                func.count(func.distinct(VocabLearningLog.source_id))
            ).where(
                *scope,
                VocabLearningLog.source_type.in_(["epub", "rss"]),
            )
            articles_res = await session.execute(articles_stmt)
            articles_count = articles_res.scalar() or 0

            # Sessions count (distinct dates)
            sessions_stmt = select(
                func.count(func.distinct(func.date(VocabLearningLog.created_at)))
            ).where(*scope)
            sessions_res = await session.execute(sessions_stmt)
            sessions_count = sessions_res.scalar() or 0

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
