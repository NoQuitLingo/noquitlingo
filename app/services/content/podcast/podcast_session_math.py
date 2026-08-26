import hashlib
from datetime import date, datetime, time, timedelta, timezone
from hmac import compare_digest
from typing import Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def hash_session_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def verify_session_token(
    stored_hash: Optional[str], provided_token: Optional[str]
) -> bool:
    if not stored_hash or not provided_token:
        return False
    return compare_digest(stored_hash, hash_session_token(provided_token))


def normalize_timezone_name(value: Optional[str]) -> str:
    candidate = str(value or "UTC").strip() or "UTC"
    try:
        ZoneInfo(candidate)
    except ZoneInfoNotFoundError as exc:
        raise ValueError(f'Unknown timezone "{candidate}"') from exc
    return candidate


def split_activity_seconds_by_local_date(
    *,
    interval_end_utc: datetime,
    total_seconds: int,
    timezone_name: str,
) -> dict[date, int]:
    """Split one committed UTC interval across local calendar dates."""

    total = max(0, int(total_seconds))
    if total == 0:
        return {}

    zone = ZoneInfo(normalize_timezone_name(timezone_name))
    interval_end = ensure_utc_datetime(interval_end_utc) or datetime.now(timezone.utc)
    cursor = interval_end - timedelta(seconds=total)
    exact_segments: list[tuple[date, float]] = []

    while cursor < interval_end:
        local_cursor = cursor.astimezone(zone)
        next_local_midnight = datetime.combine(
            local_cursor.date() + timedelta(days=1),
            time.min,
            tzinfo=zone,
        )
        segment_end = min(interval_end, next_local_midnight.astimezone(timezone.utc))
        if segment_end <= cursor:
            segment_end = interval_end
        exact_segments.append(
            (local_cursor.date(), (segment_end - cursor).total_seconds())
        )
        cursor = segment_end

    remaining = total
    result: dict[date, int] = {}
    for index, (local_date, exact_seconds) in enumerate(exact_segments):
        seconds = (
            remaining
            if index == len(exact_segments) - 1
            else min(remaining, max(0, int(round(exact_seconds))))
        )
        if seconds > 0:
            result[local_date] = result.get(local_date, 0) + seconds
        remaining -= seconds
    return result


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
