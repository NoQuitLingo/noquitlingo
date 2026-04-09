from datetime import datetime
from typing import Any, Dict

from sqlalchemy import and_, case, func, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.core import ReadingSession, SentenceLearningRecord
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastListeningDelta,
    PodcastListeningSession,
)
from app.models.orm import ReviewItem, ReviewLog, VoiceSession


async def fetch_overall_totals(
    session: AsyncSession,
    *,
    cutoff: datetime,
    user_id: str,
) -> Dict[str, int]:
    sentence_subq = (
        select(
            func.sum(SentenceLearningRecord.dwell_time_ms).label("s_time"),
            func.sum(SentenceLearningRecord.word_count).label("s_words"),
            func.count(func.distinct(SentenceLearningRecord.source_id)).label(
                "s_articles"
            ),
        )
        .where(
            and_(
                SentenceLearningRecord.created_at >= cutoff,
                SentenceLearningRecord.user_id == user_id,
            )
        )
        .subquery()
    )

    has_valid_quality = ReadingSession.reading_quality.in_(["high", "medium", "low"])

    reading_subq = (
        select(
            func.sum(ReadingSession.total_active_seconds).label("r_time"),
            func.sum(
                case(
                    (has_valid_quality, ReadingSession.validated_word_count),
                    else_=0,
                )
            ).label("r_words"),
            func.count(case((has_valid_quality, ReadingSession.id), else_=None)).label(
                "r_sessions"
            ),
            func.count(
                func.distinct(
                    case(
                        (has_valid_quality, ReadingSession.source_id),
                        else_=None,
                    )
                )
            ).label("r_articles"),
        )
        .where(
            and_(
                ReadingSession.started_at >= cutoff,
                ReadingSession.user_id == user_id,
            )
        )
        .subquery()
    )

    voice_subq = (
        select(func.sum(VoiceSession.total_active_seconds).label("v_time"))
        .where(
            and_(
                VoiceSession.started_at >= cutoff,
                VoiceSession.user_id == user_id,
            )
        )
        .subquery()
    )

    review_subq = (
        select(func.sum(ReviewLog.duration_ms).label("rv_time"))
        .join(ReviewItem)
        .where(and_(ReviewLog.reviewed_at >= cutoff, ReviewItem.user_id == user_id))
        .subquery()
    )

    podcast_v1_scalar = (
        select(func.coalesce(func.sum(PodcastListeningSession.total_active_seconds), 0))
        .where(
            and_(
                PodcastListeningSession.started_at >= cutoff,
                PodcastListeningSession.user_id == user_id,
                PodcastListeningSession.tracking_version == 1,
            )
        )
        .scalar_subquery()
    )
    podcast_v2_scalar = (
        select(func.coalesce(func.sum(PodcastListeningDelta.delta_seconds), 0))
        .select_from(PodcastListeningDelta)
        .join(
            PodcastListeningSession,
            PodcastListeningDelta.session_id == PodcastListeningSession.id,
        )
        .where(
            and_(
                PodcastListeningDelta.occurred_at >= cutoff,
                PodcastListeningDelta.user_id == user_id,
                PodcastListeningSession.tracking_version == 2,
            )
        )
        .scalar_subquery()
    )

    podcast_subq = select(
        (podcast_v1_scalar + podcast_v2_scalar).label("p_time")
    ).subquery()

    stmt = select(
        sentence_subq.c.s_time,
        sentence_subq.c.s_words,
        sentence_subq.c.s_articles,
        reading_subq.c.r_time,
        reading_subq.c.r_words,
        reading_subq.c.r_sessions,
        reading_subq.c.r_articles,
        voice_subq.c.v_time,
        review_subq.c.rv_time,
        podcast_subq.c.p_time,
    )

    res = await session.execute(stmt)
    row = res.first()
    if row is None:
        row = (0, 0, 0, 0, 0, 0, 0, 0, 0, 0)

    sentence_ms = row[0] or 0
    review_ms = row[8] or 0

    return {
        "sentence_seconds": sentence_ms // 1000,
        "sentence_words": row[1] or 0,
        "sentence_articles": row[2] or 0,
        "reading_seconds": row[3] or 0,
        "reading_words": row[4] or 0,
        "reading_sessions": row[5] or 0,
        "reading_articles": row[6] or 0,
        "voice_seconds": row[7] or 0,
        "review_seconds": review_ms // 1000,
        "podcast_seconds": row[9] or 0,
    }


def _day_trunc_tz(user_tz: str, col):
    utc_aware = func.timezone("UTC", col)
    user_local = func.timezone(user_tz, utc_aware)
    return func.date_trunc("day", user_local)


async def fetch_daily_study_data(
    session: AsyncSession,
    *,
    cutoff: datetime,
    user_id: str,
    timezone: str,
) -> Dict[str, Any]:
    user_tz = timezone

    sentence_stmt = (
        select(
            _day_trunc_tz(user_tz, SentenceLearningRecord.created_at).label("day"),
            func.sum(SentenceLearningRecord.dwell_time_ms),
        )
        .where(
            and_(
                SentenceLearningRecord.created_at >= cutoff,
                SentenceLearningRecord.user_id == user_id,
            )
        )
        .group_by("day")
        .order_by("day")
    )
    sentence_res = await session.execute(sentence_stmt)
    sentence_days = {
        row[0].date().isoformat(): (row[1] or 0) // 1000 for row in sentence_res
    }

    reading_stmt = (
        select(
            _day_trunc_tz(user_tz, ReadingSession.started_at).label("day"),
            func.sum(ReadingSession.total_active_seconds),
        )
        .where(
            and_(
                ReadingSession.started_at >= cutoff,
                ReadingSession.user_id == user_id,
            )
        )
        .group_by("day")
        .order_by("day")
    )
    reading_res = await session.execute(reading_stmt)
    reading_days = {row[0].date().isoformat(): row[1] or 0 for row in reading_res}

    voice_stmt = (
        select(
            _day_trunc_tz(user_tz, VoiceSession.started_at).label("day"),
            func.sum(VoiceSession.total_active_seconds),
        )
        .where(
            and_(
                VoiceSession.started_at >= cutoff,
                VoiceSession.user_id == user_id,
            )
        )
        .group_by("day")
        .order_by("day")
    )
    voice_res = await session.execute(voice_stmt)
    voice_days = {row[0].date().isoformat(): row[1] or 0 for row in voice_res}

    review_stmt = (
        select(
            _day_trunc_tz(user_tz, ReviewLog.reviewed_at).label("day"),
            func.sum(ReviewLog.duration_ms),
        )
        .join(ReviewItem)
        .where(and_(ReviewLog.reviewed_at >= cutoff, ReviewItem.user_id == user_id))
        .group_by("day")
        .order_by("day")
    )
    review_res = await session.execute(review_stmt)
    review_days = {
        row[0].date().isoformat(): (row[1] or 0) // 1000 for row in review_res
    }

    podcast_v1_stmt = (
        select(
            _day_trunc_tz(user_tz, PodcastListeningSession.started_at).label("day"),
            func.sum(PodcastListeningSession.total_active_seconds),
        )
        .where(
            and_(
                PodcastListeningSession.started_at >= cutoff,
                PodcastListeningSession.user_id == user_id,
                PodcastListeningSession.tracking_version == 1,
            )
        )
        .group_by("day")
        .order_by("day")
    )
    podcast_v1_res = await session.execute(podcast_v1_stmt)
    podcast_days = {row[0].date().isoformat(): row[1] or 0 for row in podcast_v1_res}

    podcast_v2_stmt = (
        select(
            _day_trunc_tz(user_tz, PodcastListeningDelta.occurred_at).label("day"),
            func.sum(PodcastListeningDelta.delta_seconds),
        )
        .join(
            PodcastListeningSession,
            PodcastListeningDelta.session_id == PodcastListeningSession.id,
        )
        .where(
            and_(
                PodcastListeningDelta.occurred_at >= cutoff,
                PodcastListeningDelta.user_id == user_id,
                PodcastListeningSession.tracking_version == 2,
            )
        )
        .group_by("day")
        .order_by("day")
    )
    podcast_v2_res = await session.execute(podcast_v2_stmt)
    for row in podcast_v2_res:
        day_key = row[0].date().isoformat()
        podcast_days[day_key] = podcast_days.get(day_key, 0) + (row[1] or 0)

    podcast_channel_v1_stmt = (
        select(
            PodcastFeed.id.label("feed_id"),
            PodcastFeed.title.label("feed_title"),
            PodcastFeed.image_url.label("feed_image_url"),
            func.sum(PodcastListeningSession.total_active_seconds).label(
                "total_seconds"
            ),
        )
        .join(
            PodcastEpisode,
            PodcastListeningSession.episode_id == PodcastEpisode.id,
        )
        .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
        .where(
            and_(
                PodcastListeningSession.started_at >= cutoff,
                PodcastListeningSession.user_id == user_id,
                PodcastListeningSession.tracking_version == 1,
            )
        )
        .group_by(PodcastFeed.id, PodcastFeed.title, PodcastFeed.image_url)
    )

    podcast_channel_v2_stmt = (
        select(
            PodcastFeed.id.label("feed_id"),
            PodcastFeed.title.label("feed_title"),
            PodcastFeed.image_url.label("feed_image_url"),
            func.sum(PodcastListeningDelta.delta_seconds).label("total_seconds"),
        )
        .join(
            PodcastListeningSession,
            PodcastListeningDelta.session_id == PodcastListeningSession.id,
        )
        .join(
            PodcastEpisode,
            PodcastListeningSession.episode_id == PodcastEpisode.id,
        )
        .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
        .where(
            and_(
                PodcastListeningDelta.occurred_at >= cutoff,
                PodcastListeningDelta.user_id == user_id,
                PodcastListeningSession.tracking_version == 2,
            )
        )
        .group_by(PodcastFeed.id, PodcastFeed.title, PodcastFeed.image_url)
    )

    podcast_channel_union = union_all(
        podcast_channel_v1_stmt,
        podcast_channel_v2_stmt,
    ).subquery()

    podcast_channel_stmt = (
        select(
            podcast_channel_union.c.feed_id,
            podcast_channel_union.c.feed_title,
            podcast_channel_union.c.feed_image_url,
            func.sum(podcast_channel_union.c.total_seconds).label("total_seconds"),
        )
        .group_by(
            podcast_channel_union.c.feed_id,
            podcast_channel_union.c.feed_title,
            podcast_channel_union.c.feed_image_url,
        )
        .order_by(func.sum(podcast_channel_union.c.total_seconds).desc())
        .limit(10)
    )
    podcast_channel_res = await session.execute(podcast_channel_stmt)
    podcast_channels = [
        {
            "feed_id": row.feed_id,
            "title": row.feed_title or f"Podcast {row.feed_id}",
            "image_url": row.feed_image_url,
            "total_seconds": row.total_seconds or 0,
            "total_minutes": round((row.total_seconds or 0) / 60),
        }
        for row in podcast_channel_res
    ]

    all_dates = sorted(
        list(
            set(
                list(sentence_days.keys())
                + list(reading_days.keys())
                + list(voice_days.keys())
                + list(review_days.keys())
                + list(podcast_days.keys())
            )
        )
    )

    daily_data = []
    for date_str in all_dates:
        s_sec = sentence_days.get(date_str, 0)
        r_sec = reading_days.get(date_str, 0)
        v_sec = voice_days.get(date_str, 0)
        rv_sec = review_days.get(date_str, 0)
        p_sec = podcast_days.get(date_str, 0)
        daily_data.append(
            {
                "date": date_str,
                "sentence_study": s_sec,
                "reading": r_sec,
                "voice": v_sec,
                "review": rv_sec,
                "podcast": p_sec,
                "total": s_sec + r_sec + v_sec + rv_sec + p_sec,
            }
        )

    return {
        "daily": daily_data,
        "podcast_channels": podcast_channels,
    }
