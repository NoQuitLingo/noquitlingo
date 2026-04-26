from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import and_, case, select, update, func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
    UserEpisodeState,
)
from app.models.orm import ContentProgressCursor
from app.services.content.podcast_progress_service import podcast_progress_service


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
        duration: Optional[int] = None,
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
            stmt = select(UserEpisodeState).where(
                UserEpisodeState.user_id == user_id,
                UserEpisodeState.episode_id == episode_id,
            )
            result = await db.execute(stmt)
            current = result.scalar_one_or_none()

            if current and current.last_synced_at:
                current_last_synced_at = self._ensure_utc_datetime(
                    current.last_synced_at
                )
                if current_last_synced_at and timestamp <= current_last_synced_at:
                    return None

        stmt = pg_insert(UserEpisodeState).values(
            user_id=user_id,
            episode_id=episode_id,
            current_position_seconds=position,
            is_finished=is_finished,
            listened_at=timestamp,
            device_id=device_id,
            device_type=device_type,
            last_synced_at=timestamp,
            playback_rate=playback_rate,
        )
        stmt = stmt.on_conflict_do_update(
            constraint="uq_user_episode_state",
            set_={
                "current_position_seconds": case(
                    (
                        UserEpisodeState.is_finished.is_(True),
                        case(
                            (
                                UserEpisodeState.current_position_seconds
                                >= stmt.excluded.current_position_seconds,
                                UserEpisodeState.current_position_seconds,
                            ),
                            else_=stmt.excluded.current_position_seconds,
                        ),
                    ),
                    else_=stmt.excluded.current_position_seconds,
                ),
                "is_finished": case(
                    (UserEpisodeState.is_finished.is_(True), True),
                    else_=stmt.excluded.is_finished,
                ),
                "listened_at": timestamp,
                "updated_at": utc_now(),
                "device_id": device_id if device_id else UserEpisodeState.device_id,
                "device_type": device_type
                if device_type
                else UserEpisodeState.device_type,
                "last_synced_at": timestamp
                if device_id
                else UserEpisodeState.last_synced_at,
                "playback_rate": playback_rate,
            },
        )
        result = await db.execute(
            stmt.returning(
                UserEpisodeState.is_finished,
                UserEpisodeState.current_position_seconds,
            )
        )
        resolved_is_finished, resolved_position = result.one()

        if duration:
            ep_update_stmt = (
                update(PodcastEpisode)
                .where(PodcastEpisode.id == episode_id)
                .values(duration_seconds=duration)
            )
            await db.execute(ep_update_stmt)

        progress = await podcast_progress_service.upsert_progress(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
            position_seconds=float(max(position or 0.0, 0.0)),
            duration_seconds=float(duration) if duration else None,
            is_finished=resolved_is_finished,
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
        return progress

    async def get_episode_state(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> Optional[PodcastEpisodeProgress]:
        return await podcast_progress_service.get_progress(db, user_id, episode_id)

    async def get_last_position(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> float:
        state = await self.get_episode_state(db, user_id, episode_id)
        return state.resume_position_seconds if state else 0.0

    async def list_devices(
        self, db: AsyncSession, user_id: str
    ) -> List[Dict[str, Any]]:
        stmt = (
            select(
                UserEpisodeState.device_id,
                UserEpisodeState.device_type,
                func.max(UserEpisodeState.last_synced_at).label("last_active"),
            )
            .where(
                UserEpisodeState.user_id == user_id,
                UserEpisodeState.device_id.isnot(None),
            )
            .group_by(UserEpisodeState.device_id, UserEpisodeState.device_type)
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
        stmt = (
            select(PodcastEpisode, PodcastFeed, PodcastEpisodeProgress)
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
                PodcastEpisodeProgress.is_finished == False,  # noqa: E712
            )
            .order_by(PodcastEpisodeProgress.updated_at.desc())
            .limit(limit)
        )

        result = await db.execute(stmt)
        rows = result.all()

        recently_played = []
        for episode, feed, progress in rows:
            last_played_at = progress.last_synced_at or progress.updated_at
            recently_played.append(
                {
                    "episode": {
                        "id": episode.id,
                        "title": episode.title,
                        "audio_url": episode.audio_url,
                        "duration_seconds": episode.duration_seconds,
                        "image_url": episode.image_url,
                    },
                    "feed": {
                        "id": feed.id,
                        "title": feed.title,
                        "image_url": feed.image_url,
                    },
                    "last_position_seconds": progress.resume_position_seconds,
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

        state_rows_result = await db.execute(
            select(UserEpisodeState).where(UserEpisodeState.user_id == user_id)
        )
        state_rows = list(state_rows_result.scalars().all())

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

        episode_ids = {int(row.episode_id) for row in state_rows}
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

        removed_state_count = 0
        for row in state_rows:
            feed_id = episode_feed_map.get(int(row.episode_id))
            if feed_id is None or feed_id not in subscribed_feed_ids:
                await db.delete(row)
                removed_state_count += 1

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
            "removed_user_episode_states": removed_state_count,
            "removed_content_progress_cursors": removed_cursor_count,
            "removed_podcast_episode_progress": removed_progress_count,
        }
