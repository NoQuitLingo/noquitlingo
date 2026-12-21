"""Account-scoped listening history over the playback and listening authorities."""

from datetime import datetime

from sqlalchemy import and_, func, literal, or_, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime
from app.models.assistant.learning import ListeningHistoryEntry
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFavoriteEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastListeningSession,
)


async def read_listening_history(
    db: AsyncSession, user_id: str, before: tuple[datetime, int] | None, limit: int
):
    progress = PodcastEpisodeProgress
    session = PodcastListeningSession
    events = union_all(
        select(
            progress.episode_id.label("episode_id"),
            func.coalesce(progress.last_synced_at, progress.updated_at).label("observed_at"),
            progress.position_seconds.label("position"),
            literal(1).label("authority"),
            progress.id.label("event_id"),
        ).where(progress.user_id == user_id, or_(progress.position_seconds > 0, progress.is_finished)),
        select(
            session.episode_id,
            func.coalesce(session.last_server_ts, session.ended_at, session.started_at),
            session.last_position_seconds,
            literal(0),
            session.id,
        ).where(
            session.user_id == user_id,
            or_(session.total_active_seconds > 0, session.last_position_seconds > 0),
        ),
    ).subquery()
    latest = select(
        events.c.episode_id,
        events.c.observed_at,
        events.c.position,
        func.row_number().over(
            partition_by=events.c.episode_id,
            order_by=(events.c.observed_at.desc(), events.c.authority.desc(), events.c.event_id.desc()),
        ).label("rank"),
    ).subquery()
    statement = (
        select(
            PodcastEpisode.id, PodcastEpisode.title, PodcastEpisode.transcript_revision,
            PodcastFeed.id.label("feed_id"), PodcastFeed.title.label("feed_title"),
            latest.c.observed_at, latest.c.position, progress.is_finished,
        )
        .select_from(latest)
        .join(PodcastEpisode, PodcastEpisode.id == latest.c.episode_id)
        .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
        .outerjoin(progress, and_(progress.episode_id == PodcastEpisode.id, progress.user_id == user_id))
        .where(latest.c.rank == 1)
    )
    if before is not None:
        when, episode = before
        statement = statement.where(or_(
            latest.c.observed_at < when,
            and_(latest.c.observed_at == when, PodcastEpisode.id < episode),
        ))
    rows = (await db.execute(statement.order_by(latest.c.observed_at.desc(), PodcastEpisode.id.desc()).limit(limit + 1))).all()
    result = [
        ListeningHistoryEntry(
            episode_id=row.id, episode_title=row.title[:768] or "Untitled episode",
            feed_id=row.feed_id, feed_title=row.feed_title[:768] or "Untitled podcast",
            last_listened_at=ensure_utc_datetime(row.observed_at).isoformat(),
            position_sec=max(0.0, row.position or 0.0), is_finished=bool(row.is_finished),
            has_transcript=bool(row.transcript_revision and row.transcript_revision != "missing"),
        ) for row in rows[:limit]
    ]
    last = rows[limit - 1] if len(rows) > limit else None
    return result, (ensure_utc_datetime(last.observed_at), last.id) if last else None


async def read_accessible_episode(db: AsyncSession, user_id: str, episode_id: int):
    episode = PodcastEpisode
    subscription = PodcastFeedSubscription
    progress = PodcastEpisodeProgress
    session = PodcastListeningSession
    favorite = PodcastFavoriteEpisode
    return (await db.execute(
        select(episode.title, episode.transcript_revision, PodcastFeed.title.label("feed_title"))
        .join(PodcastFeed, PodcastFeed.id == episode.feed_id)
        .where(episode.id == episode_id, or_(
            select(subscription.feed_id).where(subscription.feed_id == episode.feed_id, subscription.user_id == user_id).exists(),
            select(progress.id).where(progress.episode_id == episode.id, progress.user_id == user_id).exists(),
            select(session.id).where(session.episode_id == episode.id, session.user_id == user_id).exists(),
            select(favorite.episode_id).where(favorite.episode_id == episode.id, favorite.user_id == user_id).exists(),
        ))
    )).one_or_none()
