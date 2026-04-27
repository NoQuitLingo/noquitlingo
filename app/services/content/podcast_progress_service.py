from dataclasses import dataclass
from datetime import datetime
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.content.podcast_orm import PodcastEpisode, PodcastEpisodeProgress


PODCAST_END_EPSILON_SECONDS = 3.0


def calculate_progress_percent(position: float, duration: float) -> Optional[float]:
    if duration <= 0:
        return None
    ratio = max(0.0, float(position or 0.0)) / max(float(duration), 1.0)
    return round(max(0.0, min(100.0, ratio * 100.0)), 1)


@dataclass(frozen=True)
class PodcastProgressSnapshot:
    position_seconds: float
    duration_seconds: float
    progress_percent: Optional[float]
    is_finished: bool
    last_mode: Optional[str]


class PodcastProgressService:
    async def upsert_progress(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
        position_seconds: float,
        duration_seconds: Optional[float] = None,
        is_finished: bool = False,
        last_mode: Optional[str] = None,
        device_id: Optional[str] = None,
        device_type: Optional[str] = None,
        timestamp: Optional[datetime] = None,
        playback_rate: float = 1.0,
        commit: bool = True,
    ) -> PodcastEpisodeProgress:
        timestamp = ensure_utc_datetime(timestamp) or utc_now()
        position = max(0.0, float(position_seconds or 0.0))
        duration = (
            max(0.0, float(duration_seconds or 0.0))
            if duration_seconds is not None
            else 0.0
        )

        result = await db.execute(
            select(PodcastEpisodeProgress).where(
                PodcastEpisodeProgress.user_id == str(user_id),
                PodcastEpisodeProgress.episode_id == int(episode_id),
            )
        )
        progress = result.scalar_one_or_none()
        if progress is None:
            progress = PodcastEpisodeProgress(
                user_id=str(user_id),
                episode_id=int(episode_id),
                position_seconds=position,
                duration_seconds=duration,
                is_finished=False,
            )
            db.add(progress)

        progress.position_seconds = position
        if duration > 0:
            progress.duration_seconds = max(float(progress.duration_seconds or 0.0), duration)
        if last_mode is not None:
            progress.last_mode = last_mode
        if device_id:
            progress.device_id = device_id
        if device_type:
            progress.device_type = device_type
        progress.last_synced_at = timestamp
        progress.playback_rate = float(playback_rate or 1.0)

        effective_duration = float(progress.duration_seconds or 0.0)
        if effective_duration <= 0:
            episode_result = await db.execute(
                select(PodcastEpisode.duration_seconds).where(
                    PodcastEpisode.id == int(episode_id)
                )
            )
            effective_duration = float(episode_result.scalar_one_or_none() or 0.0)
            if effective_duration > 0:
                progress.duration_seconds = effective_duration

        percent = calculate_progress_percent(position, effective_duration)
        effectively_complete = (
            effective_duration > 0
            and position > 0
            and position >= max(0.0, effective_duration - PODCAST_END_EPSILON_SECONDS)
        )
        progress.is_finished = bool(
            progress.is_finished or is_finished or effectively_complete
        )

        if commit:
            await db.commit()
            await db.refresh(progress)
        else:
            await db.flush()
        return progress

    async def get_progress(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> Optional[PodcastEpisodeProgress]:
        result = await db.execute(
            select(PodcastEpisodeProgress).where(
                PodcastEpisodeProgress.user_id == str(user_id),
                PodcastEpisodeProgress.episode_id == int(episode_id),
            )
        )
        return result.scalar_one_or_none()

    def snapshot(
        self, progress: Optional[PodcastEpisodeProgress]
    ) -> PodcastProgressSnapshot:
        if progress is None:
            return PodcastProgressSnapshot(0.0, 0.0, None, False, None)
        duration = float(progress.duration_seconds or 0.0)
        position = float(progress.position_seconds or 0.0)
        return PodcastProgressSnapshot(
            position_seconds=position,
            duration_seconds=duration,
            progress_percent=calculate_progress_percent(position, duration),
            is_finished=bool(progress.is_finished),
            last_mode=progress.last_mode,
        )


podcast_progress_service = PodcastProgressService()
