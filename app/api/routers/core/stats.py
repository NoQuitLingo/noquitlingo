"""
Simplified Stats API Router.
Removed: /api/stats (legacy Attempt-based stats), goals endpoints.
Kept: /api/performance (simplified)
"""

from typing import Literal
from fastapi import APIRouter, Query, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from app.api.deps.auth import get_current_user_id
from app.services.core.cache_service import cache_service
from app.database import (
    get_performance_data,
    get_daily_study_time,
)
from app.database.performance import PerformanceDataUnavailable
from app.core.db import get_db, AsyncSessionLocal
from app.models.core.performance_schemas import (
    PerformanceResponse,
    StudyTimeDetailResponse,
)

router = APIRouter()

# Retire older cache entries which could encode a DB failure as zero activity.
_PERFORMANCE_SCHEMA_VERSION = "review-breakdown-v2"


def _normalize_timezone(tz: str) -> tuple[str, str | None]:
    candidate = (tz or "").strip()
    if not candidate:
        return "UTC", "Invalid timezone parameter; falling back to UTC."
    try:
        ZoneInfo(candidate)
    except ZoneInfoNotFoundError:
        return "UTC", f'Unknown timezone "{candidate}"; falling back to UTC.'
    return candidate, None


@router.get("/api/performance", response_model=PerformanceResponse)
async def api_get_performance(
    days: int = Query(30, ge=7, le=365),
    granularity: Literal["day", "week", "month"] = Query("day"),
    user_id: str = Depends(get_current_user_id),
):
    """
    Get simplified performance dashboard data.
    Returns factual study time and reading statistics.
    """

    content_ver = await cache_service.get_version("content", user_id)
    stats_ver = await cache_service.get_version("stats", user_id)
    review_ver = await cache_service.get_version("review", user_id)
    podcast_ver = await cache_service.get_version("podcast", user_id)
    cache_key = cache_service.namespaced(
        "stats",
        "performance",
        _PERFORMANCE_SCHEMA_VERSION,
        "u",
        user_id,
        "days",
        str(days),
        "granularity",
        granularity,
        "cv",
        str(content_ver),
        "sv",
        str(stats_ver),
        "rv",
        str(review_ver),
        "pv",
        str(podcast_ver),
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    try:
        async with AsyncSessionLocal() as perf_db:
            data = await get_performance_data(days=days, user_id=user_id, db=perf_db)
    except PerformanceDataUnavailable as exc:
        raise HTTPException(status_code=503, detail="performance_unavailable") from exc
    await cache_service.set(cache_key, data, ttl_seconds=45)
    return data


@router.get("/api/performance/study-time", response_model=StudyTimeDetailResponse)
async def api_get_study_time_detail(
    days: int = Query(30, ge=7, le=365),
    granularity: Literal["day", "week", "month"] = Query("day"),
    tz: str = Query(
        "UTC",
        description="User's IANA timezone (e.g., Asia/Shanghai, America/New_York)",
    ),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Get detailed daily study time breakdown.

    The 'tz' parameter specifies the user's local timezone for correct daily grouping.
    Without this, early morning sessions (e.g., 7AM Beijing time) would be incorrectly
    attributed to the previous day (since 7AM Beijing = 23:00 UTC previous day).
    """
    resolved_tz, tz_warning = _normalize_timezone(tz)
    content_ver = await cache_service.get_version("content", user_id)
    stats_ver = await cache_service.get_version("stats", user_id)
    review_ver = await cache_service.get_version("review", user_id)
    podcast_ver = await cache_service.get_version("podcast", user_id)
    cache_key = cache_service.namespaced(
        "stats",
        "study_time",
        _PERFORMANCE_SCHEMA_VERSION,
        "u",
        user_id,
        "days",
        str(days),
        "granularity",
        granularity,
        "tz",
        resolved_tz,
        "cv",
        str(content_ver),
        "sv",
        str(stats_ver),
        "rv",
        str(review_ver),
        "pv",
        str(podcast_ver),
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    payload = await get_daily_study_time(
        days=days,
        user_id=user_id,
        timezone=resolved_tz,
        granularity=granularity,
        db=db,
    )
    if isinstance(payload.get("meta"), dict) and payload["meta"].get("db_error"):
        raise HTTPException(status_code=503, detail="performance_unavailable")

    if tz_warning:
        meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
        warnings = (
            meta.get("warnings") if isinstance(meta.get("warnings"), list) else []
        )
        warnings.append(tz_warning)
        meta["warnings"] = warnings
        meta["requested_timezone"] = tz
        meta["resolved_timezone"] = resolved_tz
        payload["meta"] = meta

    await cache_service.set(cache_key, payload, ttl_seconds=45)
    return payload
