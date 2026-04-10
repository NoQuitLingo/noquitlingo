import secrets
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.podcast_orm import (
    PodcastListeningDelta,
    PodcastListeningSession,
)
from app.services.learning.progress_cursor_service import upsert_progress_cursor
from app.services.content.podcast_session_math import (
    coerce_occurred_at,
    hash_session_token,
    resolve_elapsed_seconds_v2,
    resolve_total_active_seconds,
    verify_session_token,
)


class PodcastSessionService:
    PODCAST_V2_MAX_STEP_SECONDS = 30.0
    PODCAST_V2_MAX_CLOCK_SKEW_SECONDS = 20.0
    PODCAST_V2_TOKEN_REQUIRED_REASONS = {"hidden", "pagehide"}

    def __init__(self, update_episode_state_callback: Callable[..., Any]):
        self._update_episode_state = update_episode_state_callback

    async def start_listening_session_v2(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        listening_mode: str = "normal",
    ) -> Tuple[PodcastListeningSession, str]:
        session_token = secrets.token_urlsafe(32)
        now_utc = datetime.now(timezone.utc)
        session = PodcastListeningSession(
            user_id=user_id,
            episode_id=episode_id,
            listening_mode=listening_mode,
            tracking_version=2,
            session_token_hash=hash_session_token(session_token),
            last_seq=0,
            last_client_ts_ms=None,
            last_server_ts=now_utc,
            last_position_seconds=0.0,
            last_is_playing=False,
            last_playback_rate=1.0,
        )
        db.add(session)

        await upsert_progress_cursor(
            db,
            user_id=user_id,
            source_type="podcast",
            content_id=str(episode_id),
            track_index=0,
            position_seconds=None,
            duration_seconds=None,
            is_finished=None,
            last_mode=(
                "podcast_intensive"
                if listening_mode == "intensive"
                else "podcast_normal"
            ),
            keep_max_position=True,
        )

        await db.commit()
        await db.refresh(session)
        return session, session_token

    async def ingest_listening_snapshot_v2(
        self,
        db: AsyncSession,
        *,
        session_id: int,
        session_token: Optional[str],
        seq: int,
        client_ts_ms: int,
        position_seconds: float,
        playback_rate: float,
        is_playing: bool,
        reason: str,
        is_finished: bool = False,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        if seq <= 0:
            raise PermissionError("Invalid sequence")

        stmt = select(PodcastListeningSession).where(
            PodcastListeningSession.id == session_id
        )
        if user_id is not None:
            stmt = stmt.where(PodcastListeningSession.user_id == user_id)
        stmt = stmt.with_for_update()

        result = await db.execute(stmt)
        session = result.scalar_one_or_none()
        if session is None:
            return None

        token_required = (
            user_id is None or reason in self.PODCAST_V2_TOKEN_REQUIRED_REASONS
        )
        if token_required and not verify_session_token(
            session.session_token_hash, session_token
        ):
            raise PermissionError("Invalid session token")

        if int(seq) <= int(session.last_seq or 0):
            return {
                "accepted": False,
                "applied_delta_seconds": 0,
                "server_total_active_seconds": int(session.total_active_seconds or 0),
                "last_seq": int(session.last_seq or 0),
            }

        now_utc = datetime.now(timezone.utc)
        elapsed_seconds = resolve_elapsed_seconds_v2(
            previous_client_ts_ms=session.last_client_ts_ms,
            current_client_ts_ms=int(client_ts_ms),
            previous_server_ts=session.last_server_ts,
            now_utc=now_utc,
            max_step_seconds=self.PODCAST_V2_MAX_STEP_SECONDS,
            max_clock_skew_seconds=self.PODCAST_V2_MAX_CLOCK_SKEW_SECONDS,
        )
        applied_delta_seconds = (
            int(round(elapsed_seconds)) if bool(session.last_is_playing) else 0
        )
        applied_delta_seconds = max(0, applied_delta_seconds)

        occurred_at = coerce_occurred_at(int(client_ts_ms), fallback_now=now_utc)

        delta = PodcastListeningDelta(
            session_id=session.id,
            user_id=session.user_id,
            episode_id=session.episode_id,
            seq=int(seq),
            delta_seconds=applied_delta_seconds,
            occurred_at=occurred_at,
            ingest_source=str(reason or "manual"),
        )
        db.add(delta)

        session.total_active_seconds = int(session.total_active_seconds or 0) + int(
            applied_delta_seconds
        )
        session.last_seq = int(seq)
        session.last_client_ts_ms = int(client_ts_ms)
        session.last_server_ts = now_utc
        session.last_position_seconds = max(0.0, float(position_seconds or 0.0))
        session.last_is_playing = bool(is_playing)
        session.last_playback_rate = float(playback_rate or 1.0)

        if reason == "end" or is_finished:
            session.ended_at = session.ended_at or now_utc

        await self._update_episode_state(
            db,
            session.user_id,
            session.episode_id,
            position=max(0.0, float(position_seconds or 0.0)),
            is_finished=is_finished,
            timestamp=now_utc,
            playback_rate=float(playback_rate or 1.0),
            commit=False,
        )

        await db.commit()
        await db.refresh(session)

        return {
            "accepted": True,
            "applied_delta_seconds": int(applied_delta_seconds),
            "server_total_active_seconds": int(session.total_active_seconds or 0),
            "last_seq": int(session.last_seq or 0),
        }

    async def end_listening_session_v2(
        self,
        db: AsyncSession,
        *,
        session_id: int,
        session_token: Optional[str],
        seq: int,
        client_ts_ms: int,
        position_seconds: float,
        playback_rate: float,
        is_playing: bool,
        reason: str,
        is_finished: bool = False,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        return await self.ingest_listening_snapshot_v2(
            db,
            session_id=session_id,
            session_token=session_token,
            seq=seq,
            client_ts_ms=client_ts_ms,
            position_seconds=position_seconds,
            playback_rate=playback_rate,
            is_playing=is_playing,
            reason=reason or "end",
            is_finished=is_finished,
            user_id=user_id,
        )

    async def start_listening_session(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        listening_mode: str = "normal",
    ) -> PodcastListeningSession:
        session = PodcastListeningSession(
            user_id=user_id,
            episode_id=episode_id,
            listening_mode=listening_mode,
        )
        db.add(session)

        await upsert_progress_cursor(
            db,
            user_id=user_id,
            source_type="podcast",
            content_id=str(episode_id),
            track_index=0,
            position_seconds=None,
            duration_seconds=None,
            is_finished=None,
            last_mode=(
                "podcast_intensive"
                if listening_mode == "intensive"
                else "podcast_normal"
            ),
            keep_max_position=True,
        )

        await db.commit()
        await db.refresh(session)
        return session

    async def update_listening_session(
        self,
        db: AsyncSession,
        session_id: int,
        total_active_seconds: int,
        last_position_seconds: float,
        is_finished: bool = False,
    ) -> Optional[PodcastListeningSession]:
        stmt = (
            select(PodcastListeningSession)
            .where(PodcastListeningSession.id == session_id)
            .with_for_update()
        )
        result = await db.execute(stmt)
        session = result.scalar_one_or_none()

        if not session:
            return None

        session.total_active_seconds = resolve_total_active_seconds(
            previous_total_active_seconds=session.total_active_seconds,
            previous_last_position_seconds=session.last_position_seconds,
            reported_total_active_seconds=total_active_seconds,
            reported_last_position_seconds=last_position_seconds,
        )
        session.last_position_seconds = max(
            float(session.last_position_seconds or 0.0),
            float(last_position_seconds or 0.0),
        )
        await db.commit()
        await db.refresh(session)

        await self._update_episode_state(
            db,
            session.user_id,
            session.episode_id,
            last_position_seconds,
            is_finished=is_finished,
        )

        return session

    async def end_listening_session(
        self,
        db: AsyncSession,
        session_id: int,
        total_active_seconds: int,
        last_position_seconds: float,
        is_finished: bool = False,
    ) -> Optional[PodcastListeningSession]:
        stmt = (
            select(PodcastListeningSession)
            .where(PodcastListeningSession.id == session_id)
            .with_for_update()
        )
        result = await db.execute(stmt)
        session = result.scalar_one_or_none()

        if not session:
            return None

        session.ended_at = datetime.now(timezone.utc)
        session.total_active_seconds = resolve_total_active_seconds(
            previous_total_active_seconds=session.total_active_seconds,
            previous_last_position_seconds=session.last_position_seconds,
            reported_total_active_seconds=total_active_seconds,
            reported_last_position_seconds=last_position_seconds,
        )
        session.last_position_seconds = max(
            float(session.last_position_seconds or 0.0),
            float(last_position_seconds or 0.0),
        )
        await db.commit()
        await db.refresh(session)

        await self._update_episode_state(
            db,
            session.user_id,
            session.episode_id,
            last_position_seconds,
            is_finished=is_finished,
        )

        return session
