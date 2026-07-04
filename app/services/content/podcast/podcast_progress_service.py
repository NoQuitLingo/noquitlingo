from dataclasses import dataclass
from datetime import datetime
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.content.podcast_orm import PodcastEpisode, PodcastEpisodeProgress
from app.services.core.cache_service import cache_service


PODCAST_END_EPSILON_SECONDS = 3.0
POSITION_EQUIVALENCE_EPSILON_SECONDS = 0.001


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


@dataclass(frozen=True)
class PodcastPositionState:
    exists: bool
    position_seconds: float
    duration_seconds: float
    progress_percent: Optional[float]
    is_finished: bool
    last_synced_at: Optional[datetime]
    server_timestamp: float
    progress_version: Optional[int]


@dataclass(frozen=True)
class PodcastPositionSyncResult:
    success: bool
    outcome: str
    applied: bool
    equivalent: bool
    conflict: bool
    state: PodcastPositionState
    message: Optional[str] = None


def _server_timestamp_ms(progress: Optional[PodcastEpisodeProgress]) -> float:
    if progress is not None and progress.last_synced_at:
        synced_at = ensure_utc_datetime(progress.last_synced_at)
        if synced_at:
            return synced_at.timestamp() * 1000
    return utc_now().timestamp() * 1000


def _mutable_progress_tuple(progress: PodcastEpisodeProgress) -> tuple[Any, ...]:
    return (
        round(float(progress.position_seconds or 0.0), 6),
        round(float(progress.duration_seconds or 0.0), 6),
        bool(progress.is_finished),
        progress.last_mode,
        progress.device_id,
        progress.device_type,
        ensure_utc_datetime(progress.last_synced_at),
        round(float(progress.playback_rate or 1.0), 6),
    )


def _positions_match(left: float, right: float) -> bool:
    return abs(float(left or 0.0) - float(right or 0.0)) <= POSITION_EQUIVALENCE_EPSILON_SECONDS


class PodcastProgressService:
    def build_position_state(
        self,
        progress: Optional[PodcastEpisodeProgress],
    ) -> PodcastPositionState:
        if progress is None:
            return PodcastPositionState(
                exists=False,
                position_seconds=0.0,
                duration_seconds=0.0,
                progress_percent=None,
                is_finished=False,
                last_synced_at=None,
                server_timestamp=utc_now().timestamp() * 1000,
                progress_version=None,
            )
        position = float(progress.position_seconds or 0.0)
        duration = float(progress.duration_seconds or 0.0)
        return PodcastPositionState(
            exists=True,
            position_seconds=position,
            duration_seconds=duration,
            progress_percent=calculate_progress_percent(position, duration),
            is_finished=bool(progress.is_finished),
            last_synced_at=ensure_utc_datetime(progress.last_synced_at),
            server_timestamp=_server_timestamp_ms(progress),
            progress_version=int(progress.progress_version or 1),
        )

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
                progress_version=1,
            )
            db.add(progress)
            before: tuple[Any, ...] | None = None
        else:
            progress.progress_version = int(progress.progress_version or 1)
            before = _mutable_progress_tuple(progress)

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

        progress.is_finished = bool(progress.is_finished or is_finished)

        if before is not None and _mutable_progress_tuple(progress) != before:
            progress.progress_version = int(progress.progress_version or 1) + 1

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

    async def get_position_state(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> PodcastPositionState:
        return self.build_position_state(
            await self.get_progress(db, user_id, episode_id)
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
        commit: bool = True,
        _retry_on_integrity: bool = True,
    ) -> PodcastPositionSyncResult:
        timestamp = ensure_utc_datetime(timestamp) or utc_now()
        position = max(0.0, float(position_seconds or 0.0))
        duration = max(0.0, float(duration_seconds or 0.0))
        progress_stmt = select(PodcastEpisodeProgress).where(
            PodcastEpisodeProgress.user_id == str(user_id),
            PodcastEpisodeProgress.episode_id == int(episode_id),
        )
        result = await db.execute(with_for_update_if_supported(progress_stmt, db))
        progress = result.scalar_one_or_none()
        transitioned_to_finished = False
        if progress is None:
            progress = PodcastEpisodeProgress(
                user_id=str(user_id),
                episode_id=int(episode_id),
                position_seconds=position,
                duration_seconds=duration,
                is_finished=True,
                progress_version=1,
                device_id=device_id,
                device_type=device_type,
                last_synced_at=timestamp,
                playback_rate=float(playback_rate or 1.0),
            )
            db.add(progress)
            changed = True
            transitioned_to_finished = True
        else:
            progress.progress_version = int(progress.progress_version or 1)
            before = _mutable_progress_tuple(progress)
            was_finished = bool(progress.is_finished)
            current_position = float(progress.position_seconds or 0.0)
            current_duration = float(progress.duration_seconds or 0.0)

            progress.is_finished = True
            if duration > 0:
                progress.duration_seconds = max(current_duration, duration)

            effective_duration = float(progress.duration_seconds or 0.0)
            if not was_finished:
                if position > current_position or current_position <= POSITION_EQUIVALENCE_EPSILON_SECONDS:
                    progress.position_seconds = max(current_position, position)
            elif current_position <= POSITION_EQUIVALENCE_EPSILON_SECONDS:
                near_end = (
                    effective_duration > 0
                    and position >= effective_duration - PODCAST_END_EPSILON_SECONDS
                )
                if near_end or position > current_position:
                    progress.position_seconds = position

            current_last_synced_at = ensure_utc_datetime(progress.last_synced_at)
            if current_last_synced_at is None or timestamp >= current_last_synced_at:
                progress.last_synced_at = timestamp
                if device_id:
                    progress.device_id = device_id
                if device_type:
                    progress.device_type = device_type
                progress.playback_rate = float(playback_rate or 1.0)

            changed = _mutable_progress_tuple(progress) != before
            transitioned_to_finished = not was_finished and bool(progress.is_finished)
            if changed:
                progress.progress_version = int(progress.progress_version or 1) + 1

        if commit:
            try:
                await db.commit()
                await db.refresh(progress)
            except IntegrityError:
                await db.rollback()
                if not _retry_on_integrity:
                    raise
                return await self.sync_completion_position(
                    db,
                    user_id=user_id,
                    episode_id=episode_id,
                    position_seconds=position_seconds,
                    duration_seconds=duration_seconds,
                    timestamp=timestamp,
                    device_id=device_id,
                    device_type=device_type,
                    playback_rate=playback_rate,
                    commit=commit,
                    _retry_on_integrity=False,
                )
            if transitioned_to_finished:
                await cache_service.bump_version("content", str(user_id))
        else:
            try:
                await db.flush()
            except IntegrityError:
                await db.rollback()
                if not _retry_on_integrity:
                    raise
                return await self.sync_completion_position(
                    db,
                    user_id=user_id,
                    episode_id=episode_id,
                    position_seconds=position_seconds,
                    duration_seconds=duration_seconds,
                    timestamp=timestamp,
                    device_id=device_id,
                    device_type=device_type,
                    playback_rate=playback_rate,
                    commit=commit,
                    _retry_on_integrity=False,
                )

        state = self.build_position_state(progress)
        outcome = "applied" if changed else "equivalent"
        return PodcastPositionSyncResult(
            success=True,
            outcome=outcome,
            applied=outcome == "applied",
            equivalent=outcome == "equivalent",
            conflict=False,
            state=state,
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
        commit: bool = True,
    ) -> PodcastPositionSyncResult:
        position = max(0.0, float(position_seconds or 0.0))
        duration = max(0.0, float(duration_seconds or 0.0))
        progress_stmt = select(PodcastEpisodeProgress).where(
            PodcastEpisodeProgress.user_id == str(user_id),
            PodcastEpisodeProgress.episode_id == int(episode_id),
        )
        result = await db.execute(with_for_update_if_supported(progress_stmt, db))
        progress = result.scalar_one_or_none()
        expects_existing = bool(expected.get("exists"))

        if not expects_existing:
            if progress is not None:
                return self._conflict_result(progress, "Expected no server progress row")
            progress = PodcastEpisodeProgress(
                user_id=str(user_id),
                episode_id=int(episode_id),
                position_seconds=position,
                duration_seconds=duration,
                is_finished=False,
                progress_version=1,
                device_id=device_id,
                device_type=device_type,
                last_synced_at=utc_now(),
                playback_rate=float(playback_rate or 1.0),
            )
            db.add(progress)
            try:
                if commit:
                    await db.commit()
                    await db.refresh(progress)
                else:
                    await db.flush()
            except IntegrityError:
                await db.rollback()
                current = await self.get_progress(db, user_id, episode_id)
                return self._conflict_result(current, "Progress row was created concurrently")
            state = self.build_position_state(progress)
            return PodcastPositionSyncResult(
                success=True,
                outcome="applied",
                applied=True,
                equivalent=False,
                conflict=False,
                state=state,
            )

        if progress is None:
            return self._conflict_result(None, "Expected server progress row")

        progress.progress_version = int(progress.progress_version or 1)
        expected_version = int(expected.get("progress_version") or 0)
        expected_position = float(expected.get("position_seconds") or 0.0)
        expected_finished = bool(expected.get("is_finished"))
        matches_expected = (
            int(progress.progress_version or 1) == expected_version
            and _positions_match(progress.position_seconds, expected_position)
            and bool(progress.is_finished) == expected_finished
        )
        if not matches_expected:
            return self._conflict_result(progress, "Server progress changed after preflight")

        before = _mutable_progress_tuple(progress)
        progress.position_seconds = position
        if duration > 0:
            progress.duration_seconds = max(float(progress.duration_seconds or 0.0), duration)
        if device_id:
            progress.device_id = device_id
        if device_type:
            progress.device_type = device_type
        progress.last_synced_at = utc_now()
        progress.playback_rate = float(playback_rate or 1.0)
        changed = _mutable_progress_tuple(progress) != before
        if changed:
            progress.progress_version = int(progress.progress_version or 1) + 1

        if commit:
            await db.commit()
            await db.refresh(progress)
        else:
            await db.flush()
        state = self.build_position_state(progress)
        outcome = "applied" if changed else "equivalent"
        return PodcastPositionSyncResult(
            success=True,
            outcome=outcome,
            applied=outcome == "applied",
            equivalent=outcome == "equivalent",
            conflict=False,
            state=state,
        )

    def _conflict_result(
        self,
        progress: Optional[PodcastEpisodeProgress],
        message: str,
    ) -> PodcastPositionSyncResult:
        return PodcastPositionSyncResult(
            success=True,
            outcome="conflict",
            applied=False,
            equivalent=False,
            conflict=True,
            state=self.build_position_state(progress),
            message=message,
        )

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
