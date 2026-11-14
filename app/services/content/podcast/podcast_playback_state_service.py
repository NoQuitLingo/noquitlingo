from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import and_, or_, select, update, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.orm import ContentProgressCursor
from app.services.core.cache_service import cache_service
from app.services.content.podcast.episode_reads import (
    PodcastEpisodeSummary,
    episode_summary_columns,
    episode_summary_from_row,
)
from app.services.content.podcast.podcast_progress_service import (
    PODCAST_END_EPSILON_SECONDS,
    calculate_progress_percent,
    podcast_progress_service,
)


PODCAST_RESUME_MIN_POSITION_SECONDS = 5.0


def _build_feed_artwork(feed: PodcastFeed) -> Dict[str, Optional[str]] | None:
    if not feed.image_url:
        return None
    return {
        "thumbnail_url": f"/api/podcast/feed/{feed.id}/artwork?variant=thumb",
        "image_url": feed.image_url,
        "version": None,
    }


def _build_episode_artwork(
    episode: PodcastEpisodeSummary,
) -> Dict[str, Optional[str]] | None:
    if not episode.image_url:
        return None
    return {
        "thumbnail_url": f"/api/podcast/episode/{episode.id}/artwork?variant=thumb",
        "image_url": episode.image_url,
        "version": None,
    }


class PodcastPlaybackStateService:
    @staticmethod
    def _ensure_utc_datetime(value: Optional[datetime]) -> Optional[datetime]:
        return ensure_utc_datetime(value)

    async def update_episode_state(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        position: float,
        is_finished: bool = False,
        duration: Optional[float] = None,
        device_id: Optional[str] = None,
        device_type: Optional[str] = None,
        timestamp: Optional[datetime] = None,
        playback_rate: float = 1.0,
        last_mode: Optional[str] = None,
        commit: bool = True,
    ) -> Optional[PodcastEpisodeProgress]:
        if timestamp is None:
            timestamp = utc_now()
        timestamp = self._ensure_utc_datetime(timestamp) or utc_now()

        if device_id:
            stmt = select(PodcastEpisodeProgress).where(
                PodcastEpisodeProgress.user_id == user_id,
                PodcastEpisodeProgress.episode_id == episode_id,
            )
            result = await db.execute(stmt)
            current = result.scalar_one_or_none()

            if current and current.last_synced_at:
                current_last_synced_at = self._ensure_utc_datetime(
                    current.last_synced_at
                )
                if current_last_synced_at and timestamp < current_last_synced_at:
                    return None

        safe_duration = max(0.0, float(duration or 0.0)) if duration else 0.0
        if safe_duration > 0:
            ep_update_stmt = (
                update(PodcastEpisode)
                .where(
                    PodcastEpisode.id == episode_id,
                    (PodcastEpisode.duration_seconds.is_(None))
                    | (PodcastEpisode.duration_seconds < int(round(safe_duration))),
                )
                .values(duration_seconds=int(round(safe_duration)))
            )
            await db.execute(ep_update_stmt)

        progress = await podcast_progress_service.upsert_progress(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
            position_seconds=float(max(position or 0.0, 0.0)),
            duration_seconds=safe_duration if safe_duration > 0 else None,
            is_finished=is_finished,
            last_mode=last_mode,
            device_id=device_id,
            device_type=device_type,
            timestamp=timestamp,
            playback_rate=playback_rate,
            commit=False,
        )

        if commit:
            await db.commit()
            await db.refresh(progress)
            if bool(progress.is_finished):
                await cache_service.bump_version("content", user_id)
        return progress

    async def get_episode_state(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> Optional[PodcastEpisodeProgress]:
        return await podcast_progress_service.get_progress(db, user_id, episode_id)

    async def get_position_state(self, db: AsyncSession, user_id: str, episode_id: int):
        return await podcast_progress_service.get_position_state(
            db, user_id, episode_id
        )

    async def sync_completion_position(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
        position_seconds: float,
        duration_seconds: float,
        timestamp: datetime,
        device_id: str,
        device_type: Optional[str] = None,
        playback_rate: float = 1.0,
    ):
        return await podcast_progress_service.sync_completion_position(
            db,
            user_id=user_id,
            episode_id=episode_id,
            position_seconds=position_seconds,
            duration_seconds=duration_seconds,
            timestamp=timestamp,
            device_id=device_id,
            device_type=device_type,
            playback_rate=playback_rate,
        )

    async def repair_progress_if_unchanged(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
        position_seconds: float,
        duration_seconds: float,
        device_id: str,
        device_type: Optional[str] = None,
        playback_rate: float = 1.0,
        expected: dict[str, Any],
    ):
        return await podcast_progress_service.repair_progress_if_unchanged(
            db,
            user_id=user_id,
            episode_id=episode_id,
            position_seconds=position_seconds,
            duration_seconds=duration_seconds,
            device_id=device_id,
            device_type=device_type,
            playback_rate=playback_rate,
            expected=expected,
        )

    async def get_last_position(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> float:
        state = await self.get_episode_state(db, user_id, episode_id)
        return state.position_seconds if state else 0.0

    async def list_devices(
        self, db: AsyncSession, user_id: str
    ) -> List[Dict[str, Any]]:
        stmt = (
            select(
                PodcastEpisodeProgress.device_id,
                PodcastEpisodeProgress.device_type,
                func.max(PodcastEpisodeProgress.last_synced_at).label("last_active"),
            )
            .where(
                PodcastEpisodeProgress.user_id == user_id,
                PodcastEpisodeProgress.device_id.isnot(None),
            )
            .group_by(
                PodcastEpisodeProgress.device_id, PodcastEpisodeProgress.device_type
            )
        )

        result = await db.execute(stmt)
        return [
            {
                "device_id": row.device_id,
                "device_type": row.device_type,
                "last_active": row.last_active,
            }
            for row in result
        ]

    async def get_recently_played(
        self, db: AsyncSession, user_id: str, limit: int = 10
    ) -> List[Dict[str, Any]]:
        # Compute effective duration: prefer progress.duration_seconds, fall back
        # to episode.duration_seconds, then 0 (unknown).
        effective_duration = func.coalesce(
            func.nullif(PodcastEpisodeProgress.duration_seconds, 0),
            PodcastEpisode.duration_seconds,
            0,
        )

        stmt = (
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .join(
                PodcastFeedSubscription,
                and_(
                    PodcastFeedSubscription.feed_id == PodcastFeed.id,
                    PodcastFeedSubscription.user_id == user_id,
                ),
            )
            .join(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(
                PodcastEpisodeProgress.is_finished.is_(False),
                PodcastEpisodeProgress.position_seconds
                > PODCAST_RESUME_MIN_POSITION_SECONDS,
                or_(
                    effective_duration <= 0,
                    PodcastEpisodeProgress.position_seconds
                    < effective_duration - PODCAST_END_EPSILON_SECONDS,
                ),
            )
            .order_by(PodcastEpisodeProgress.updated_at.desc())
            .limit(limit)
        )

        result = await db.execute(stmt)
        rows = result.mappings()

        recently_played: List[Dict[str, Any]] = []
        for row in rows:
            episode = episode_summary_from_row(row)
            feed = row["PodcastFeed"]
            progress = row["PodcastEpisodeProgress"]
            position = float(progress.position_seconds or 0.0)
            duration_base = (
                float(progress.duration_seconds or 0.0)
                if progress.duration_seconds and progress.duration_seconds > 0
                else float(episode.duration_seconds or 0.0)
            )
            progress_percent = calculate_progress_percent(position, duration_base)
            last_played_at = progress.last_synced_at or progress.updated_at
            recently_played.append(
                {
                    "episode": {
                        "id": episode.id,
                        "title": episode.title,
                        "audio_url": episode.audio_url,
                        "duration_seconds": episode.duration_seconds,
                        "image_url": episode.image_url,
                        "artwork": _build_episode_artwork(episode),
                        "position_seconds": position,
                        "progress_percent": progress_percent,
                        "is_finished": bool(progress.is_finished),
                    },
                    "feed": {
                        "id": feed.id,
                        "title": feed.title,
                        "image_url": feed.image_url,
                        "artwork": _build_feed_artwork(feed),
                    },
                    "last_played_at": last_played_at.isoformat()
                    if last_played_at
                    else None,
                }
            )

        return recently_played

    async def cleanup_unsubscribed_progress(
        self, db: AsyncSession, user_id: str
    ) -> Dict[str, int]:
        subscribed_feed_ids_result = await db.execute(
            select(PodcastFeedSubscription.feed_id).where(
                PodcastFeedSubscription.user_id == user_id
            )
        )
        subscribed_feed_ids = {
            int(feed_id)
            for feed_id in subscribed_feed_ids_result.scalars().all()
            if isinstance(feed_id, int)
        }

        cursor_rows_result = await db.execute(
            select(ContentProgressCursor).where(
                ContentProgressCursor.user_id == user_id,
                ContentProgressCursor.source_type == "podcast",
            )
        )
        cursor_rows = list(cursor_rows_result.scalars().all())

        progress_rows_result = await db.execute(
            select(PodcastEpisodeProgress).where(
                PodcastEpisodeProgress.user_id == user_id
            )
        )
        progress_rows = list(progress_rows_result.scalars().all())

        episode_ids: set[int] = set()
        for cursor in cursor_rows:
            try:
                episode_ids.add(int(cursor.content_id))
            except (TypeError, ValueError):
                continue
        episode_ids.update(int(row.episode_id) for row in progress_rows)

        episode_feed_map: Dict[int, int] = {}
        if episode_ids:
            episode_feed_rows_result = await db.execute(
                select(PodcastEpisode.id, PodcastEpisode.feed_id).where(
                    PodcastEpisode.id.in_(episode_ids)
                )
            )
            episode_feed_map = {
                int(episode_id): int(feed_id)
                for episode_id, feed_id in episode_feed_rows_result.all()
                if isinstance(episode_id, int) and isinstance(feed_id, int)
            }

        removed_cursor_count = 0
        for cursor in cursor_rows:
            try:
                episode_id = int(cursor.content_id)
            except (TypeError, ValueError):
                episode_id = 0

            feed_id = episode_feed_map.get(episode_id)
            if feed_id is None or feed_id not in subscribed_feed_ids:
                await db.delete(cursor)
                removed_cursor_count += 1

        removed_progress_count = 0
        for progress in progress_rows:
            feed_id = episode_feed_map.get(int(progress.episode_id))
            if feed_id is None or feed_id not in subscribed_feed_ids:
                await db.delete(progress)
                removed_progress_count += 1

        await db.commit()

        return {
            "removed_content_progress_cursors": removed_cursor_count,
            "removed_podcast_episode_progress": removed_progress_count,
        }
