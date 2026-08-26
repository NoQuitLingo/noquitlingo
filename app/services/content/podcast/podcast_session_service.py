import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.db.upsert import (
    insert_for_session,
    on_conflict_do_update_for_session,
    with_for_update_if_supported,
)
from app.models.content.podcast_orm import PodcastListeningSession
from app.models.learning.learning_orm import ContentActivityDaily
from app.services.core.cache_service import cache_service
from app.services.content.podcast.podcast_session_math import (
    coerce_occurred_at,
    ensure_utc_datetime,
    hash_session_token,
    normalize_timezone_name,
    resolve_position_elapsed_seconds_v2,
    resolve_elapsed_seconds_v2,
    split_activity_seconds_by_local_date,
    verify_session_token,
)


class PodcastSessionService:
    PODCAST_V2_MAX_STEP_SECONDS = 30.0
    PODCAST_V2_MAX_CLOCK_SKEW_SECONDS = 20.0
    PODCAST_V2_TOKEN_REQUIRED_REASONS = {"hidden", "pagehide"}
    PODCAST_STATS_CACHE_BUMP_INTERVAL_SECONDS = 45

    @staticmethod
    def _native_catchup_equivalent_response() -> Dict[str, Any]:
        return {
            "accepted": True,
            "applied_delta_seconds": 0,
            "equivalent": True,
        }

    def __init__(self, update_episode_state_callback: Callable[..., Any]):
        self._update_episode_state = update_episode_state_callback

    async def start_listening_session_v2(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        listening_mode: str = "normal",
        timezone_name: str = "UTC",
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
            timezone=normalize_timezone_name(timezone_name),
        )
        db.add(session)

        await db.commit()
        await db.refresh(session)
        return session, session_token

    @staticmethod
    async def _record_daily_activity(
        db: AsyncSession,
        *,
        session: PodcastListeningSession,
        interval_end_utc: datetime,
        active_seconds: int,
    ) -> None:
        mode = (
            "podcast_intensive"
            if session.listening_mode == "intensive"
            else "podcast_normal"
        )
        now = utc_now()
        for local_date, seconds in split_activity_seconds_by_local_date(
            interval_end_utc=interval_end_utc,
            total_seconds=active_seconds,
            timezone_name=session.timezone,
        ).items():
            stmt = insert_for_session(db, ContentActivityDaily).values(
                user_id=session.user_id,
                source_type="podcast",
                source_id=str(session.episode_id),
                mode=mode,
                local_date=local_date,
                active_seconds=seconds,
                word_count_delta=0,
                created_at=now,
                updated_at=now,
            )
            stmt = on_conflict_do_update_for_session(
                stmt,
                db,
                constraint="uq_content_activity_daily_user_source_mode_date",
                index_elements=[
                    "user_id",
                    "source_type",
                    "source_id",
                    "mode",
                    "local_date",
                ],
                set_={
                    "active_seconds": ContentActivityDaily.active_seconds + seconds,
                    "updated_at": now,
                },
            )
            await db.execute(stmt)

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
        is_interacting: bool = False,
        reason: str,
        is_finished: bool = False,
        duration_seconds: Optional[float] = None,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        if seq <= 0:
            raise PermissionError("Invalid sequence")

        stmt = select(PodcastListeningSession).where(
            PodcastListeningSession.id == session_id
        )
        if user_id is not None:
            stmt = stmt.where(PodcastListeningSession.user_id == user_id)
        stmt = with_for_update_if_supported(stmt, db)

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
        previous_server_ts = ensure_utc_datetime(session.last_server_ts)
        current_is_active = bool(is_playing) or bool(is_interacting)
        previous_client_ts_ms = session.last_client_ts_ms
        client_gap_seconds = (
            max(0.0, (int(client_ts_ms) - int(previous_client_ts_ms)) / 1000.0)
            if previous_client_ts_ms is not None
            else 0.0
        )
        previous_position_seconds = float(session.last_position_seconds or 0.0)
        current_position_seconds = float(position_seconds or 0.0)
        position_moved = abs(current_position_seconds - previous_position_seconds) > 0.1
        stale_paused_interaction_resume = (
            bool(session.last_is_playing)
            and not bool(is_playing)
            and bool(is_interacting)
            and reason == "manual"
            and not position_moved
            and client_gap_seconds >= self.PODCAST_V2_MAX_STEP_SECONDS
        )
        elapsed_seconds = resolve_elapsed_seconds_v2(
            previous_client_ts_ms=previous_client_ts_ms,
            current_client_ts_ms=int(client_ts_ms),
            previous_server_ts=previous_server_ts,
            now_utc=now_utc,
            max_step_seconds=self.PODCAST_V2_MAX_STEP_SECONDS,
            max_clock_skew_seconds=self.PODCAST_V2_MAX_CLOCK_SKEW_SECONDS,
        )
        if bool(session.last_is_playing):
            position_elapsed_seconds = resolve_position_elapsed_seconds_v2(
                previous_last_position_seconds=session.last_position_seconds,
                current_position_seconds=position_seconds,
                previous_playback_rate=session.last_playback_rate,
            )
            if previous_server_ts is not None:
                position_elapsed_seconds = min(
                    position_elapsed_seconds,
                    max(0.0, (now_utc - previous_server_ts).total_seconds()),
                )
            if (
                elapsed_seconds >= self.PODCAST_V2_MAX_STEP_SECONDS
                and position_elapsed_seconds > elapsed_seconds
            ):
                elapsed_seconds = position_elapsed_seconds
        applied_delta_seconds = (
            int(round(elapsed_seconds))
            if bool(session.last_is_playing) and not stale_paused_interaction_resume
            else 0
        )
        applied_delta_seconds = max(0, applied_delta_seconds)

        occurred_at = coerce_occurred_at(int(client_ts_ms), fallback_now=now_utc)
        if applied_delta_seconds > 0:
            await self._record_daily_activity(
                db,
                session=session,
                interval_end_utc=occurred_at,
                active_seconds=applied_delta_seconds,
            )

        session.total_active_seconds = int(session.total_active_seconds or 0) + int(
            applied_delta_seconds
        )
        session.last_seq = int(seq)
        session.last_client_ts_ms = int(client_ts_ms)
        session.last_server_ts = now_utc
        session.last_position_seconds = max(0.0, float(position_seconds or 0.0))
        # For v2 sessions this field stores the last committed active-study state,
        # not just literal audio playback, so intensive transcript interaction can
        # contribute to study time without changing the aggregation model.
        session.last_is_playing = current_is_active
        session.last_playback_rate = float(playback_rate or 1.0)

        if reason == "end" or is_finished:
            session.ended_at = session.ended_at or now_utc

        await self._update_episode_state(
            db,
            session.user_id,
            session.episode_id,
            position=max(0.0, float(position_seconds or 0.0)),
            duration=duration_seconds,
            is_finished=is_finished,
            timestamp=now_utc,
            playback_rate=float(playback_rate or 1.0),
            last_mode=(
                "podcast_intensive"
                if session.listening_mode == "intensive"
                else "podcast_normal"
            ),
            commit=False,
        )

        await db.commit()
        await db.refresh(session)

        if reason == "end" or is_finished:
            await cache_service.bump_version("content", session.user_id)

        if applied_delta_seconds > 0:
            await cache_service.bump_version_throttled(
                "podcast",
                session.user_id,
                self.PODCAST_STATS_CACHE_BUMP_INTERVAL_SECONDS,
            )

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
        is_interacting: bool = False,
        reason: str,
        is_finished: bool = False,
        duration_seconds: Optional[float] = None,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        return await self.ingest_listening_snapshot_v2(
            db,
            session_id=session_id,
            session_token=session_token,
            seq=seq,
            client_ts_ms=client_ts_ms,
            position_seconds=position_seconds,
            duration_seconds=duration_seconds,
            playback_rate=playback_rate,
            is_playing=is_playing,
            is_interacting=is_interacting,
            reason=reason or "end",
            is_finished=is_finished,
            user_id=user_id,
        )

    async def record_native_listening_catchup(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
        idempotency_key: str,
        from_position_seconds: float,
        to_position_seconds: float,
        occurred_at: datetime,
        playback_rate: float = 1.0,
        listening_mode: str = "normal",
        timezone_name: str = "UTC",
    ) -> Dict[str, Any]:
        key = str(idempotency_key or "").strip()
        if not key:
            raise ValueError("idempotency_key is required")

        dedupe_hash = hash_session_token(f"native-catchup:{user_id}:{episode_id}:{key}")
        existing = await db.execute(
            select(PodcastListeningSession).where(
                PodcastListeningSession.user_id == str(user_id),
                PodcastListeningSession.session_token_hash == dedupe_hash,
            )
        )
        if existing.scalars().first() is not None:
            return self._native_catchup_equivalent_response()

        from_position = max(0.0, float(from_position_seconds or 0.0))
        to_position = max(0.0, float(to_position_seconds or 0.0))
        playback_rate = max(0.25, float(playback_rate or 1.0))
        delta_seconds = int(
            round(max(0.0, to_position - from_position) / playback_rate)
        )
        if delta_seconds <= 0:
            return self._native_catchup_equivalent_response()

        occurred_at = ensure_utc_datetime(occurred_at) or datetime.now(timezone.utc)
        session = PodcastListeningSession(
            user_id=str(user_id),
            episode_id=int(episode_id),
            listening_mode=(
                "intensive" if str(listening_mode).lower() == "intensive" else "normal"
            ),
            tracking_version=2,
            session_token_hash=dedupe_hash,
            started_at=occurred_at - timedelta(seconds=delta_seconds),
            ended_at=occurred_at,
            total_active_seconds=delta_seconds,
            last_seq=1,
            last_client_ts_ms=int(occurred_at.timestamp() * 1000),
            last_server_ts=occurred_at,
            last_position_seconds=to_position,
            last_is_playing=False,
            last_playback_rate=playback_rate,
            timezone=normalize_timezone_name(timezone_name),
        )
        try:
            db.add(session)
            await db.flush()
            await self._record_daily_activity(
                db,
                session=session,
                interval_end_utc=occurred_at,
                active_seconds=delta_seconds,
            )

            await db.commit()
        except IntegrityError:
            await db.rollback()
            return self._native_catchup_equivalent_response()

        await cache_service.bump_version("podcast", session.user_id)
        return {
            "accepted": True,
            "applied_delta_seconds": delta_seconds,
            "equivalent": False,
        }
