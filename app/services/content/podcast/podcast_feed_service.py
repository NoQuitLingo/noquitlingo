import asyncio
import logging
from typing import Any, Dict, Optional

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.services.content.podcast.episode_reads import (
    PodcastEpisodeSummary,
    episode_summary_columns,
    episode_summary_from_row,
)
from app.services.content.podcast.podcast_progress_service import (
    calculate_progress_percent,
)
from app.services.content.podcast.podcast_artwork_prewarm_service import (
    schedule_podcast_artwork_prewarm,
)

logger = logging.getLogger(__name__)


def build_feed_artwork_dict(
    feed_id: int, image_url: str | None
) -> dict[str, str | None] | None:
    if not isinstance(image_url, str) or not image_url.strip():
        return None
    return {
        "thumbnail_url": f"/api/podcast/feed/{feed_id}/artwork?variant=thumb",
        "image_url": image_url,
        "version": None,
    }


def build_episode_artwork_dict(
    episode_id: int,
    image_url: str | None,
) -> dict[str, str | None] | None:
    if not isinstance(image_url, str) or not image_url.strip():
        return None
    return {
        "thumbnail_url": f"/api/podcast/episode/{episode_id}/artwork?variant=thumb",
        "image_url": image_url,
        "version": None,
    }


def build_episode_progress_fields(
    episode: PodcastEpisodeSummary,
    progress: Optional[PodcastEpisodeProgress],
) -> Dict[str, Any]:
    position = float(progress.position_seconds or 0.0) if progress else 0.0
    duration_base = (
        float(progress.duration_seconds or 0.0)
        if progress and progress.duration_seconds > 0
        else float(episode.duration_seconds or 0.0)
    )
    # Preserve the observation time, not the time this list was fetched.
    observed = ensure_utc_datetime(progress.last_synced_at) if progress else None
    return {
        "position_seconds": position,
        "position_updated_at_ms": int(observed.timestamp() * 1000)
        if observed
        else None,
        "progress_percent": calculate_progress_percent(position, duration_base),
        "is_finished": bool(progress.is_finished) if progress else False,
    }


class PodcastFeedService:
    def __init__(self, refresh_runner=None, artwork_prewarm_scheduler=None) -> None:
        from app.services.content.podcast.podcast_feed_refresh_runner import (
            PodcastFeedRefreshRunner,
        )

        self._artwork_prewarm_scheduler = (
            artwork_prewarm_scheduler or schedule_podcast_artwork_prewarm
        )
        self.refresh_runner = refresh_runner or PodcastFeedRefreshRunner(
            artwork_prewarm_scheduler=self._artwork_prewarm_scheduler
        )

    async def parse_feed(self, rss_url: str) -> Dict[str, Any]:
        return await self.refresh_runner.parse_url(rss_url)

    async def get_feed_with_episodes(
        self,
        db: AsyncSession,
        user_id: str,
        feed_id: int,
        limit: int = 50,
        offset: int = 0,
        query: Optional[str] = None,
        progress_filter: str = "all",
    ) -> Optional[Dict[str, Any]]:
        sub_stmt = select(PodcastFeedSubscription).where(
            PodcastFeedSubscription.feed_id == feed_id,
            PodcastFeedSubscription.user_id == user_id,
        )
        sub_result = await db.execute(sub_stmt)
        is_subscribed = sub_result.scalar_one_or_none() is not None

        feed_stmt = select(PodcastFeed).where(PodcastFeed.id == feed_id)
        feed_result = await db.execute(feed_stmt)
        feed = feed_result.scalar_one_or_none()

        if not feed:
            return None

        # Also cover feeds created before the prewarm feature was deployed:
        # opening the feed detail schedules its fallback thumb without delaying
        # the response or requiring a playback request first.
        self._schedule_artwork_prewarm(
            feed_source_url=getattr(feed, "image_url", None),
        )

        search_text = (query or "").strip()
        progress_filter = (
            progress_filter
            if progress_filter in {"all", "unfinished", "finished"}
            else "all"
        )
        episode_filters = [PodcastEpisode.feed_id == feed_id]
        if search_text:
            pattern = f"%{search_text}%"
            episode_filters.append(PodcastEpisode.title.ilike(pattern))

        if progress_filter == "finished":
            episode_filters.append(PodcastEpisodeProgress.is_finished.is_(True))
        elif progress_filter == "unfinished":
            episode_filters.append(
                or_(
                    PodcastEpisodeProgress.id.is_(None),
                    PodcastEpisodeProgress.is_finished.is_(False),
                )
            )

        user_progress_join = and_(
            PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
            PodcastEpisodeProgress.user_id == user_id,
        )

        count_stmt = (
            select(func.count(PodcastEpisode.id))
            .select_from(PodcastEpisode)
            .outerjoin(PodcastEpisodeProgress, user_progress_join)
            .where(*episode_filters)
        )
        count_result = await db.execute(count_stmt)
        total_episodes = count_result.scalar_one()

        ep_stmt = (
            select(*episode_summary_columns(), PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .outerjoin(
                PodcastEpisodeProgress,
                user_progress_join,
            )
            .where(*episode_filters)
            .order_by(PodcastEpisode.published_at.desc())
            .limit(limit)
            .offset(offset)
        )
        ep_result = await db.execute(ep_stmt)
        rows = ep_result.mappings()

        episodes = []
        for row in rows:
            episode = episode_summary_from_row(row)
            progress = row["PodcastEpisodeProgress"]
            progress_fields = build_episode_progress_fields(episode, progress)
            episodes.append(
                {
                    "id": episode.id,
                    "guid": episode.guid,
                    "title": episode.title,
                    "description": episode.description,
                    "audio_url": episode.audio_url,
                    "file_size": episode.file_size,
                    "duration_seconds": episode.duration_seconds,
                    "chapters": episode.chapters,
                    "image_url": episode.image_url,
                    "artwork": build_episode_artwork_dict(
                        episode.id,
                        episode.image_url,
                    ),
                    "published_at": episode.published_at.isoformat()
                    if episode.published_at
                    else None,
                    "transcript_status": episode.transcript_status,
                    **progress_fields,
                }
            )

        return {
            "feed": feed,
            "is_subscribed": is_subscribed,
            "episodes": episodes,
            "total_episodes": total_episodes,
        }

    def _schedule_artwork_prewarm(self, *, feed_source_url: str | None) -> None:
        try:
            self._artwork_prewarm_scheduler(feed_source_url=feed_source_url)
        except Exception as exc:
            logger.warning(
                "Podcast artwork prewarm scheduling failed: error_type=%s",
                type(exc).__name__,
            )

    async def refresh_feed(
        self,
        db: AsyncSession,
        user_id: str,
        feed_id: int,
    ) -> int:
        _ = db
        if not await self.refresh_runner.is_subscribed(
            user_id=user_id,
            feed_id=feed_id,
        ):
            return 0

        result = await self.refresh_runner.refresh_one(
            feed_id,
            reason="manual",
        )
        if result.status == "failed":
            raise ValueError(
                f"Failed to refresh feed: {result.failure_code or 'unknown'}"
            )
        return int(result.new_episodes or 0)

    async def refresh_feed_by_id(
        self,
        db: AsyncSession,
        feed_id: int,
        *,
        max_age_seconds: int | None = None,
        lock: bool = False,
        skip_locked: bool = False,
    ) -> int:
        _ = (db, lock, skip_locked)
        result = await self.refresh_runner.refresh_one(
            feed_id,
            reason="scheduled" if max_age_seconds is not None else "manual",
            max_age_seconds=max_age_seconds,
        )
        if result.status == "failed":
            raise ValueError(
                f"Failed to refresh feed: {result.failure_code or 'unknown'}"
            )
        return int(result.new_episodes or 0)

    async def refresh_due_subscribed_feeds(
        self,
        db: AsyncSession,
        *,
        max_age_seconds: int,
    ) -> Dict[str, int]:
        from app.services.content.podcast.podcast_feed_refresh_runner import (
            RefreshBudget,
        )

        _ = db
        stats = await self.refresh_runner.run_due(
            max_age_seconds=max(int(max_age_seconds), 1),
            budget=RefreshBudget(),
        )
        return {
            "feeds_checked": stats.feeds_checked,
            "feeds_refreshed": stats.feeds_refreshed,
            "failed_feeds": stats.failed_feeds,
            "new_episodes": stats.new_episodes,
        }

    async def start_subscribed_feed_auto_refresher(
        self,
        interval_seconds: int,
        initial_delay: int = 0,
        session_factory=None,
        sleep=None,
    ) -> None:
        from app.services.content.podcast.podcast_feed_refresh_runner import (
            RefreshBudget,
        )

        from app.services.core.deployment_runtime import producer_sleep

        _ = session_factory
        sleep_fn = sleep or producer_sleep
        delay = max(int(initial_delay), 0)
        if delay:
            await sleep_fn(delay)
        interval = max(int(interval_seconds), 1)
        while True:
            try:
                await self.refresh_runner.run_due(
                    max_age_seconds=interval,
                    budget=RefreshBudget(),
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "Podcast subscribed feed refresh cycle failed: error_type=%s",
                    type(exc).__name__,
                )
            await sleep_fn(interval)
