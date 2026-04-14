import hashlib
from datetime import datetime, timezone
from hmac import compare_digest
from typing import Optional


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def verify_session_token(
    stored_hash: Optional[str], provided_token: Optional[str]
) -> bool:
    if not stored_hash or not provided_token:
        return False
    return compare_digest(stored_hash, hash_session_token(provided_token))


def clamp_seconds(value: Optional[float], max_seconds: float) -> float:
    if value is None:
        return 0.0
    return max(0.0, min(float(value), max_seconds))


def ensure_utc_datetime(value: Optional[datetime]) -> Optional[datetime]:
    if value is None:
        return None
    if value.tzinfo is None or value.utcoffset() is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def resolve_elapsed_seconds_v2(
    previous_client_ts_ms: Optional[int],
    current_client_ts_ms: int,
    previous_server_ts: Optional[datetime],
    now_utc: datetime,
    *,
    max_step_seconds: float,
    max_clock_skew_seconds: float,
) -> float:
    now_utc = ensure_utc_datetime(now_utc) or datetime.now(timezone.utc)
    previous_server_ts = ensure_utc_datetime(previous_server_ts)

    dt_client = None
    if previous_client_ts_ms is not None:
        dt_client = clamp_seconds(
            (float(current_client_ts_ms) - float(previous_client_ts_ms)) / 1000.0,
            max_step_seconds,
        )

    dt_server = None
    if previous_server_ts is not None:
        dt_server = clamp_seconds(
            (now_utc - previous_server_ts).total_seconds(),
            max_step_seconds,
        )

    if dt_client is None and dt_server is None:
        return 0.0
    if dt_client is None:
        return float(dt_server or 0.0)
    if dt_server is None:
        return float(dt_client)

    if abs(dt_client - dt_server) <= max_clock_skew_seconds:
        return float(dt_client)
    return float(dt_server)


def coerce_occurred_at(client_ts_ms: int, fallback_now: datetime) -> datetime:
    try:
        if client_ts_ms <= 0:
            return fallback_now
        return datetime.fromtimestamp(client_ts_ms / 1000.0, tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return fallback_now


def resolve_total_active_seconds(
    previous_total_active_seconds: int,
    previous_last_position_seconds: float,
    reported_total_active_seconds: int,
    reported_last_position_seconds: float,
) -> int:
    """Merge reported active seconds with server state conservatively.

    We trust client-reported active time first, then recover missed foreground/
    background intervals from positive playback position delta after the first
    meaningful checkpoint in this session.
    """

    previous_total = max(0, int(previous_total_active_seconds or 0))
    previous_position = max(0.0, float(previous_last_position_seconds or 0.0))
    reported_total = max(0, int(reported_total_active_seconds or 0))
    reported_position = max(0.0, float(reported_last_position_seconds or 0.0))

    merged_total = max(previous_total, reported_total)

    has_checkpoint = previous_total > 0 or previous_position > 0
    if has_checkpoint:
        position_gain = max(0.0, reported_position - previous_position)
        if position_gain > 0:
            merged_total = max(merged_total, previous_total + int(position_gain))

    return merged_total


def resolve_position_elapsed_seconds_v2(
    previous_last_position_seconds: float,
    current_position_seconds: float,
    previous_playback_rate: float,
) -> float:
    previous_position = max(0.0, float(previous_last_position_seconds or 0.0))
    current_position = max(0.0, float(current_position_seconds or 0.0))
    position_gain = max(0.0, current_position - previous_position)
    playback_rate = max(0.25, float(previous_playback_rate or 1.0))
    return position_gain / playback_rate
