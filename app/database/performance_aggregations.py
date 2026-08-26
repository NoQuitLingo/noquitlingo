from calendar import monthrange
from datetime import date, datetime, timedelta, timezone as dt_timezone
from typing import Any, Dict
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, exists, func, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.database.core import SentenceLearningRecord
from app.db.capabilities import dialect_name_from_session
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastListeningDelta,
    PodcastListeningSession,
)
from app.models.orm import (
    ContentActivityDaily,
    ContentProgress,
    UserActionEvent,
    VoiceSession,
)


def _canonical_review_submit_filter():
    """Count one timing authority when legacy and migrated events coexist."""
    migrated_event = aliased(UserActionEvent)
    has_migrated_copy = exists(
        select(migrated_event.id).where(
            migrated_event.user_id == UserActionEvent.user_id,
            migrated_event.content_id == UserActionEvent.content_id,
            migrated_event.event_name == "review_submit",
            migrated_event.module == "review",
            migrated_event.source == "sentence-review-migration",
        )
    )
    return and_(
        UserActionEvent.event_name == "review_submit",
        UserActionEvent.module == "review",
        or_(
            UserActionEvent.source == "sentence-review-migration",
            UserActionEvent.action != "rate",
            ~has_migrated_copy,
        ),
    )


def _review_active_delta_filter():
    return and_(
        UserActionEvent.event_name == "review_active_delta",
        UserActionEvent.event_version == 2,
        UserActionEvent.module == "review",
        UserActionEvent.action == "active_delta",
    )


def _review_time_authority_filter():
    """Combine canonical v1 answer latency with accepted v2 active deltas."""
    return or_(_canonical_review_submit_filter(), _review_active_delta_filter())


def _review_kind_expression():
    """Classify explicit Article deltas; all legacy/non-Article rows are Sentence."""
    return case(
        (
            UserActionEvent.attributes["review_kind"].as_string() == "article",
            "article",
        ),
        else_="sentence",
    )


def _normalize_review_kind(value: Any) -> str:
    return "article" if str(value or "").lower() == "article" else "sentence"


async def fetch_overall_totals(
    session: AsyncSession,
    *,
    cutoff: datetime,
    user_id: str,
) -> Dict[str, int]:
    sentence_time_scalar = (
        select(func.coalesce(func.sum(ContentActivityDaily.active_seconds), 0))
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "sentence_study",
            )
        )
        .scalar_subquery()
    )
    sentence_words_scalar = (
        select(func.coalesce(func.sum(SentenceLearningRecord.word_count), 0))
        .where(
            and_(
                SentenceLearningRecord.created_at >= cutoff,
                SentenceLearningRecord.user_id == user_id,
            )
        )
        .scalar_subquery()
    )
    sentence_articles_scalar = (
        select(func.count(func.distinct(SentenceLearningRecord.source_id)))
        .where(
            and_(
                SentenceLearningRecord.created_at >= cutoff,
                SentenceLearningRecord.user_id == user_id,
            )
        )
        .scalar_subquery()
    )

    reading_time_scalar = (
        select(func.coalesce(func.sum(ContentActivityDaily.active_seconds), 0))
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "reading",
                ContentActivityDaily.source_type != "comic",
            )
        )
        .scalar_subquery()
    )
    reading_words_scalar = (
        select(func.coalesce(func.sum(ContentActivityDaily.word_count_delta), 0))
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "reading",
                ContentActivityDaily.source_type == "epub",
            )
        )
        .scalar_subquery()
    )
    reading_active_days_scalar = (
        select(func.count(func.distinct(ContentActivityDaily.local_date)))
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "reading",
                ContentActivityDaily.source_type != "comic",
            )
        )
        .scalar_subquery()
    )
    reading_articles_scalar = (
        select(func.count(func.distinct(ContentActivityDaily.source_id)))
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "reading",
                ContentActivityDaily.source_type != "comic",
            )
        )
        .scalar_subquery()
    )

    voice_time_scalar = (
        select(func.coalesce(func.sum(VoiceSession.total_active_seconds), 0))
        .where(
            and_(
                VoiceSession.started_at >= cutoff,
                VoiceSession.user_id == user_id,
            )
        )
        .scalar_subquery()
    )

    sentence_review_time_scalar = (
        select(func.coalesce(func.sum(UserActionEvent.duration_ms), 0))
        .where(
            and_(
                UserActionEvent.occurred_at >= cutoff,
                UserActionEvent.user_id == user_id,
                _review_time_authority_filter(),
                _review_kind_expression() == "sentence",
            )
        )
        .scalar_subquery()
    )
    article_review_time_scalar = (
        select(func.coalesce(func.sum(UserActionEvent.duration_ms), 0))
        .where(
            and_(
                UserActionEvent.occurred_at >= cutoff,
                UserActionEvent.user_id == user_id,
                _review_time_authority_filter(),
                _review_kind_expression() == "article",
            )
        )
        .scalar_subquery()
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

    visual_reading_seconds_scalar = (
        select(func.coalesce(func.sum(ContentActivityDaily.active_seconds), 0))
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.source_type == "comic",
                ContentActivityDaily.mode == "reading",
            )
        )
        .scalar_subquery()
    )
    visual_reading_pages_scalar = (
        select(func.coalesce(func.sum(ContentProgress.anchor_index + 1), 0))
        .where(
            and_(
                ContentProgress.last_activity_at >= cutoff,
                ContentProgress.user_id == user_id,
                ContentProgress.source_type == "comic",
                ContentProgress.anchor_kind == "page",
            )
        )
        .scalar_subquery()
    )
    visual_reading_sources_scalar = (
        select(func.count(func.distinct(ContentProgress.source_id)))
        .where(
            and_(
                ContentProgress.last_activity_at >= cutoff,
                ContentProgress.user_id == user_id,
                ContentProgress.source_type == "comic",
                ContentProgress.anchor_kind == "page",
            )
        )
        .scalar_subquery()
    )
    youtube_time_scalar = (
        select(func.coalesce(func.sum(ContentActivityDaily.active_seconds), 0))
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.source_type == "youtube",
                ContentActivityDaily.mode == "youtube",
            )
        )
        .scalar_subquery()
    )

    stmt = select(
        sentence_time_scalar.label("s_time"),
        sentence_words_scalar.label("s_words"),
        sentence_articles_scalar.label("s_articles"),
        reading_time_scalar.label("r_time"),
        reading_words_scalar.label("r_words"),
        reading_active_days_scalar.label("r_active_days"),
        reading_articles_scalar.label("r_articles"),
        voice_time_scalar.label("v_time"),
        sentence_review_time_scalar.label("srv_time"),
        article_review_time_scalar.label("arv_time"),
        (podcast_v1_scalar + podcast_v2_scalar).label("p_time"),
        visual_reading_seconds_scalar.label("vr_time"),
        visual_reading_pages_scalar.label("vr_pages"),
        visual_reading_sources_scalar.label("vr_sources"),
        youtube_time_scalar.label("yt_time"),
    )

    res = await session.execute(stmt)
    row = res.first()
    if row is None:
        row = (0,) * 15

    def _row_value(index: int) -> int:
        try:
            return int(row[index] or 0)
        except (IndexError, TypeError, ValueError):
            return 0

    sentence_review_seconds = _row_value(8) // 1000
    article_review_seconds = _row_value(9) // 1000

    return {
        "sentence_seconds": _row_value(0),
        "sentence_words": _row_value(1),
        "sentence_articles": _row_value(2),
        "reading_seconds": _row_value(3),
        "reading_words": _row_value(4),
        "reading_active_days": _row_value(5),
        "reading_articles": _row_value(6),
        "voice_seconds": _row_value(7),
        "sentence_review_seconds": sentence_review_seconds,
        "article_review_seconds": article_review_seconds,
        "review_seconds": sentence_review_seconds + article_review_seconds,
        "podcast_seconds": _row_value(10),
        "visual_reading_seconds": _row_value(11),
        "visual_reading_pages": _row_value(12),
        "visual_reading_sources": _row_value(13),
        "youtube_seconds": _row_value(14),
    }


def _local_today_iso(user_tz: str) -> str:
    return datetime.now(ZoneInfo(user_tz)).date().isoformat()


def _prune_future_daily_rows(daily_data: list[Dict[str, Any]], *, user_tz: str):
    local_today = _local_today_iso(user_tz)
    return [row for row in daily_data if str(row.get("date") or "") <= local_today]


_STUDY_TIME_COMPONENT_FIELDS = (
    "sentence_study",
    "reading",
    "visual_reading",
    "youtube",
    "voice",
    "podcast_normal",
    "podcast_intensive",
    "podcast",
)


def _review_milliseconds(row: Dict[str, Any]) -> tuple[int, int]:
    if "_sentence_review_ms" in row or "_article_review_ms" in row:
        return (
            int(row.get("_sentence_review_ms") or 0),
            int(row.get("_article_review_ms") or 0),
        )

    article_review = int(row.get("article_review") or 0)
    if "sentence_review" in row:
        sentence_review = int(row.get("sentence_review") or 0)
    else:
        # Preserve compatibility with callers that still supply only the merged
        # Review seconds field. Legacy Review data is Sentence Review.
        sentence_review = int(row.get("review") or 0) - article_review
    return max(sentence_review, 0) * 1000, max(article_review, 0) * 1000


def _finalize_review_bucket(row: Dict[str, Any]) -> Dict[str, Any]:
    sentence_review_ms, article_review_ms = _review_milliseconds(row)
    row.pop("_sentence_review_ms", None)
    row.pop("_article_review_ms", None)
    sentence_review = sentence_review_ms // 1000
    article_review = article_review_ms // 1000
    review = sentence_review + article_review
    row["sentence_review"] = sentence_review
    row["article_review"] = article_review
    row["review"] = review
    row["total"] = (
        int(row.get("sentence_study") or 0)
        + int(row.get("reading") or 0)
        + int(row.get("visual_reading") or 0)
        + int(row.get("youtube") or 0)
        + int(row.get("voice") or 0)
        + review
        + int(row.get("podcast") or 0)
    )
    return row


def _aggregate_daily_rows(
    daily_data: list[Dict[str, Any]], *, granularity: str
) -> list[Dict[str, Any]]:
    if granularity == "day":
        return [_finalize_review_bucket(dict(row)) for row in daily_data]

    buckets: dict[str, Dict[str, Any]] = {}

    for row in daily_data:
        try:
            row_date = date.fromisoformat(str(row.get("date") or ""))
        except ValueError:
            continue

        if granularity == "week":
            period_start = row_date - timedelta(days=row_date.weekday())
            period_end = period_start + timedelta(days=6)
            label = period_start.isoformat()
        elif granularity == "month":
            period_start = date(row_date.year, row_date.month, 1)
            period_end = date(
                row_date.year,
                row_date.month,
                monthrange(row_date.year, row_date.month)[1],
            )
            label = f"{row_date.year}-{row_date.month:02d}"
        else:
            return [_finalize_review_bucket(dict(item)) for item in daily_data]

        bucket_key = period_start.isoformat()
        bucket = buckets.get(bucket_key)
        if bucket is None:
            bucket = {
                "date": bucket_key,
                "label": label,
                "period_start": period_start.isoformat(),
                "period_end": period_end.isoformat(),
                **{field: 0 for field in _STUDY_TIME_COMPONENT_FIELDS},
                "_sentence_review_ms": 0,
                "_article_review_ms": 0,
            }
            buckets[bucket_key] = bucket

        for field in _STUDY_TIME_COMPONENT_FIELDS:
            bucket[field] += int(row.get(field) or 0)
        sentence_review_ms, article_review_ms = _review_milliseconds(row)
        bucket["_sentence_review_ms"] += sentence_review_ms
        bucket["_article_review_ms"] += article_review_ms

    return [_finalize_review_bucket(buckets[key]) for key in sorted(buckets.keys())]


def _day_trunc_tz(user_tz: str, col):
    # Study-time event columns are TIMESTAMPTZ; timezone(tz, col) returns the
    # user's local wall-clock timestamp for correct local-day bucketing.
    return func.date_trunc("day", func.timezone(user_tz, col))


def _day_bucket_expr(session: AsyncSession, user_tz: str, col):
    if dialect_name_from_session(session) == "sqlite":
        return func.date(col)
    return _day_trunc_tz(user_tz, col)


def _bucket_day_key(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value)
    return text[:10] if len(text) >= 10 else None


def _event_local_day_key(value: Any, *, user_tz: str) -> str | None:
    if value is None:
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value.isoformat()
    if not isinstance(value, datetime):
        text = str(value).replace("Z", "+00:00")
        try:
            value = datetime.fromisoformat(text)
        except ValueError:
            return _bucket_day_key(value)
    if value.tzinfo is None:
        value = value.replace(tzinfo=dt_timezone.utc)
    return value.astimezone(ZoneInfo(user_tz)).date().isoformat()


def _result_row_value(row, attr: str, index: int, default=None):
    value = getattr(row, attr, None)
    if value is not None:
        return value
    try:
        return row[index]
    except (IndexError, KeyError, TypeError):
        return default


def _normalize_podcast_listening_mode(mode: Any) -> str:
    return "intensive" if str(mode or "").lower() == "intensive" else "normal"


def _add_podcast_seconds(
    *,
    day_key: str | None,
    raw_mode: Any,
    seconds: int,
    podcast_normal_days: dict[str, int],
    podcast_intensive_days: dict[str, int],
):
    if day_key is None:
        return
    mode = _normalize_podcast_listening_mode(raw_mode)
    if mode == "intensive":
        podcast_intensive_days[day_key] = (
            podcast_intensive_days.get(day_key, 0) + seconds
        )
    else:
        podcast_normal_days[day_key] = podcast_normal_days.get(day_key, 0) + seconds


def _add_podcast_day_seconds(
    row,
    *,
    podcast_normal_days: dict[str, int],
    podcast_intensive_days: dict[str, int],
):
    day = _result_row_value(row, "day", 0)
    raw_mode = _result_row_value(row, "listening_mode", 1, "normal")
    mode = _normalize_podcast_listening_mode(raw_mode)
    seconds_index = 2 if isinstance(raw_mode, str) else 1
    seconds = int(_result_row_value(row, "total_seconds", seconds_index, 0) or 0)
    _add_podcast_seconds(
        day_key=_bucket_day_key(day),
        raw_mode=mode,
        seconds=seconds,
        podcast_normal_days=podcast_normal_days,
        podcast_intensive_days=podcast_intensive_days,
    )


async def fetch_daily_study_data(
    session: AsyncSession,
    *,
    cutoff: datetime,
    user_id: str,
    timezone: str,
    granularity: str = "day",
) -> Dict[str, Any]:
    user_tz = timezone
    is_sqlite = dialect_name_from_session(session) == "sqlite"

    sentence_stmt = (
        select(
            ContentActivityDaily.local_date.label("day"),
            func.sum(ContentActivityDaily.active_seconds),
        )
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "sentence_study",
            )
        )
        .group_by("day")
        .order_by("day")
    )
    sentence_res = await session.execute(sentence_stmt)
    sentence_days = {row[0].isoformat(): row[1] or 0 for row in sentence_res}

    reading_stmt = (
        select(
            ContentActivityDaily.local_date.label("day"),
            func.sum(ContentActivityDaily.active_seconds),
        )
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "reading",
                ContentActivityDaily.source_type != "comic",
            )
        )
        .group_by("day")
        .order_by("day")
    )
    reading_res = await session.execute(reading_stmt)
    reading_days = {row[0].isoformat(): row[1] or 0 for row in reading_res}

    visual_reading_stmt = (
        select(
            ContentActivityDaily.local_date.label("day"),
            func.sum(ContentActivityDaily.active_seconds),
        )
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.mode == "reading",
                ContentActivityDaily.source_type == "comic",
            )
        )
        .group_by("day")
        .order_by("day")
    )
    visual_reading_res = await session.execute(visual_reading_stmt)
    visual_reading_days = {
        row[0].isoformat(): row[1] or 0 for row in visual_reading_res
    }

    youtube_stmt = (
        select(
            ContentActivityDaily.local_date.label("day"),
            func.sum(ContentActivityDaily.active_seconds),
        )
        .where(
            and_(
                ContentActivityDaily.local_date >= cutoff.date(),
                ContentActivityDaily.user_id == user_id,
                ContentActivityDaily.source_type == "youtube",
                ContentActivityDaily.mode == "youtube",
            )
        )
        .group_by("day")
        .order_by("day")
    )
    youtube_res = await session.execute(youtube_stmt)
    youtube_days = {row[0].isoformat(): row[1] or 0 for row in youtube_res}

    if is_sqlite:
        voice_stmt = (
            select(
                VoiceSession.started_at.label("day"),
                VoiceSession.total_active_seconds,
            )
            .where(
                and_(
                    VoiceSession.started_at >= cutoff,
                    VoiceSession.user_id == user_id,
                )
            )
            .order_by(VoiceSession.started_at.asc())
        )
    else:
        voice_stmt = (
            select(
                _day_bucket_expr(session, user_tz, VoiceSession.started_at).label(
                    "day"
                ),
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
    if is_sqlite:
        voice_days: dict[str, int] = {}
        for row in voice_res:
            day_key = _event_local_day_key(row[0], user_tz=user_tz)
            if day_key is not None:
                voice_days[day_key] = voice_days.get(day_key, 0) + int(row[1] or 0)
    else:
        voice_days = {
            key: row[1] or 0
            for row in voice_res
            if (key := _bucket_day_key(row[0])) is not None
        }

    review_kind_expr = _review_kind_expression()
    if is_sqlite:
        review_stmt = (
            select(
                UserActionEvent.occurred_at.label("day"),
                review_kind_expr.label("review_kind"),
                UserActionEvent.duration_ms,
            )
            .where(
                and_(
                    UserActionEvent.occurred_at >= cutoff,
                    UserActionEvent.user_id == user_id,
                    _review_time_authority_filter(),
                )
            )
            .order_by(UserActionEvent.occurred_at.asc())
        )
    else:
        review_day_expr = _day_bucket_expr(
            session, user_tz, UserActionEvent.occurred_at
        )
        review_stmt = (
            select(
                review_day_expr.label("day"),
                review_kind_expr.label("review_kind"),
                func.sum(UserActionEvent.duration_ms),
            )
            .where(
                and_(
                    UserActionEvent.occurred_at >= cutoff,
                    UserActionEvent.user_id == user_id,
                    _review_time_authority_filter(),
                )
            )
            .group_by(review_day_expr, review_kind_expr)
            .order_by(review_day_expr)
        )
    review_res = await session.execute(review_stmt)
    sentence_review_ms_days: dict[str, int] = {}
    article_review_ms_days: dict[str, int] = {}
    for row in review_res:
        day_key = (
            _event_local_day_key(row[0], user_tz=user_tz)
            if is_sqlite
            else _bucket_day_key(row[0])
        )
        if day_key is None:
            continue
        destination = (
            article_review_ms_days
            if _normalize_review_kind(row[1]) == "article"
            else sentence_review_ms_days
        )
        destination[day_key] = destination.get(day_key, 0) + int(row[2] or 0)

    if is_sqlite:
        podcast_v1_stmt = (
            select(
                PodcastListeningSession.started_at.label("day"),
                PodcastListeningSession.listening_mode.label("listening_mode"),
                PodcastListeningSession.total_active_seconds.label("total_seconds"),
            )
            .where(
                and_(
                    PodcastListeningSession.started_at >= cutoff,
                    PodcastListeningSession.user_id == user_id,
                    PodcastListeningSession.tracking_version == 1,
                )
            )
            .order_by(PodcastListeningSession.started_at.asc())
        )
    else:
        podcast_v1_stmt = (
            select(
                _day_bucket_expr(
                    session, user_tz, PodcastListeningSession.started_at
                ).label("day"),
                PodcastListeningSession.listening_mode.label("listening_mode"),
                func.sum(PodcastListeningSession.total_active_seconds).label(
                    "total_seconds"
                ),
            )
            .where(
                and_(
                    PodcastListeningSession.started_at >= cutoff,
                    PodcastListeningSession.user_id == user_id,
                    PodcastListeningSession.tracking_version == 1,
                )
            )
            .group_by("day", PodcastListeningSession.listening_mode)
            .order_by("day")
        )
    podcast_v1_res = await session.execute(podcast_v1_stmt)
    podcast_normal_days: dict[str, int] = {}
    podcast_intensive_days: dict[str, int] = {}
    for row in podcast_v1_res:
        if is_sqlite:
            _add_podcast_seconds(
                day_key=_event_local_day_key(row[0], user_tz=user_tz),
                raw_mode=row[1],
                seconds=int(row[2] or 0),
                podcast_normal_days=podcast_normal_days,
                podcast_intensive_days=podcast_intensive_days,
            )
        else:
            _add_podcast_day_seconds(
                row,
                podcast_normal_days=podcast_normal_days,
                podcast_intensive_days=podcast_intensive_days,
            )

    if is_sqlite:
        podcast_v2_stmt = (
            select(
                PodcastListeningDelta.occurred_at.label("day"),
                PodcastListeningSession.listening_mode.label("listening_mode"),
                PodcastListeningDelta.delta_seconds.label("total_seconds"),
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
            .order_by(PodcastListeningDelta.occurred_at.asc())
        )
    else:
        podcast_v2_stmt = (
            select(
                _day_bucket_expr(
                    session, user_tz, PodcastListeningDelta.occurred_at
                ).label("day"),
                PodcastListeningSession.listening_mode.label("listening_mode"),
                func.sum(PodcastListeningDelta.delta_seconds).label("total_seconds"),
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
            .group_by("day", PodcastListeningSession.listening_mode)
            .order_by("day")
        )
    podcast_v2_res = await session.execute(podcast_v2_stmt)
    for row in podcast_v2_res:
        if is_sqlite:
            _add_podcast_seconds(
                day_key=_event_local_day_key(row[0], user_tz=user_tz),
                raw_mode=row[1],
                seconds=int(row[2] or 0),
                podcast_normal_days=podcast_normal_days,
                podcast_intensive_days=podcast_intensive_days,
            )
        else:
            _add_podcast_day_seconds(
                row,
                podcast_normal_days=podcast_normal_days,
                podcast_intensive_days=podcast_intensive_days,
            )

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
                + list(visual_reading_days.keys())
                + list(youtube_days.keys())
                + list(voice_days.keys())
                + list(sentence_review_ms_days.keys())
                + list(article_review_ms_days.keys())
                + list(podcast_normal_days.keys())
                + list(podcast_intensive_days.keys())
            )
        )
    )

    daily_data = []
    for date_str in all_dates:
        s_sec = sentence_days.get(date_str, 0)
        r_sec = reading_days.get(date_str, 0)
        vr_sec = visual_reading_days.get(date_str, 0)
        yt_sec = youtube_days.get(date_str, 0)
        v_sec = voice_days.get(date_str, 0)
        sentence_review_ms = sentence_review_ms_days.get(date_str, 0)
        article_review_ms = article_review_ms_days.get(date_str, 0)
        p_normal_sec = podcast_normal_days.get(date_str, 0)
        p_intensive_sec = podcast_intensive_days.get(date_str, 0)
        p_sec = p_normal_sec + p_intensive_sec
        daily_data.append(
            {
                "date": date_str,
                "sentence_study": s_sec,
                "reading": r_sec,
                "visual_reading": vr_sec,
                "youtube": yt_sec,
                "voice": v_sec,
                "_sentence_review_ms": sentence_review_ms,
                "_article_review_ms": article_review_ms,
                "podcast_normal": p_normal_sec,
                "podcast_intensive": p_intensive_sec,
                "podcast": p_sec,
            }
        )

    pruned_daily_data = _prune_future_daily_rows(daily_data, user_tz=user_tz)

    return {
        "daily": _aggregate_daily_rows(pruned_daily_data, granularity=granularity),
        "podcast_channels": podcast_channels,
        "meta": {
            "requested_timezone": user_tz,
            "resolved_timezone": user_tz,
            "granularity": granularity,
            "content_activity_date_source": "client_local_date",
            "db_error": False,
        },
    }
