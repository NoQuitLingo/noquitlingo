"""Replay measured local listening intervals without moving playback position.

V2 live sessions remain available for older clients. A v3 local session never
also starts V2; the existing position/native-ledger owners retain their scope.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from fastapi import HTTPException
from sqlalchemy import select
from app.core.datetime_utils import utc_now
from app.models.content.podcast_local_activity_schemas import (
    PodcastLocalActivityRequest,
)
from app.models.content.podcast_orm import PodcastEpisode
from app.services.content.podcast.podcast_session_math import (
    normalize_timezone_name,
    split_activity_seconds_by_local_date,
)
from app.services.content.podcast.podcast_session_service import PodcastSessionService
from app.services.core.cache_invalidation import invalidate_statistics
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.learning.local_activity_service import (
    claim_activity_receipt,
    has_activity_receipt,
)


def local_listening_seconds(request: PodcastLocalActivityRequest) -> int:
    previous, current = request.previous, request.current
    if current.seq <= previous.seq or not request.event_id.endswith(f":{current.seq}"):
        raise HTTPException(status_code=422, detail="invalid_listening_sequence")
    gap = (current.client_ts_ms - previous.client_ts_ms) / 1000
    if gap < 0 or gap > 86400:
        raise HTTPException(status_code=422, detail="invalid_listening_interval")
    if not (previous.is_playing or previous.is_interacting):
        return 0
    position_moved = abs(current.position_seconds - previous.position_seconds) > 0.1
    if (
        not current.is_playing
        and current.is_interacting
        and current.reason == "manual"
        and not position_moved
        and gap >= 30
    ):
        return 0
    elapsed = min(30, gap)
    # Preserve the native-ledger catch-up rule: only observed media advance can
    # extend a delayed heartbeat, capped by the actual measured elapsed time.
    advance = min(
        gap,
        max(0, current.position_seconds - previous.position_seconds)
        / previous.playback_rate,
    )
    if elapsed >= 30 and advance > elapsed:
        elapsed = advance
    return max(0, round(elapsed))


async def record_local_listening(
    db, user_id: str, request: PodcastLocalActivityRequest
):
    if await has_activity_receipt(db, user_id, request):
        return {"status": "ok", "event_id": request.event_id}
    try:
        zone = normalize_timezone_name(request.timezone)
    except ValueError as exc:
        raise HTTPException(
            status_code=422, detail="invalid_statistics_timezone"
        ) from exc
    seconds = local_listening_seconds(request)
    end = datetime.fromtimestamp(request.current.client_ts_ms / 1000, tz=timezone.utc)
    if end > utc_now() + timedelta(days=1):
        raise HTTPException(status_code=422, detail="invalid_listening_interval")
    days = split_activity_seconds_by_local_date(
        interval_end_utc=end, total_seconds=seconds, timezone_name=zone
    )
    if not days or request.local_date != min(days):
        raise HTTPException(status_code=422, detail="invalid_listening_date")
    episode = await db.scalar(
        select(PodcastEpisode.id).where(PodcastEpisode.id == request.episode_id)
    )
    if episode is None:
        raise HTTPException(status_code=404, detail="podcast_episode_unavailable")
    if not await claim_activity_receipt(db, user_id, request):
        return {"status": "ok", "event_id": request.event_id}
    await PodcastSessionService._record_daily_activity(
        db,
        session=SimpleNamespace(
            user_id=user_id,
            episode_id=episode,
            listening_mode=request.listening_mode,
            timezone=zone,
        ),
        interval_end_utc=end,
        active_seconds=seconds,
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="podcast",
        entity_type="local_listening_activity",
        entity_id=request.event_id,
        operation="record",
        client_mutation_id=request.event_id,
        payload=request.model_dump(mode="json"),
        commit=False,
    )
    await db.commit()
    await invalidate_statistics(user_id)
    return {"status": "ok", "event_id": request.event_id}
