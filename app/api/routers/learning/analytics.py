from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.analytics_schemas import (
    AnalyticsBatchRequest,
    AnalyticsBatchResponse,
    UserActivityBasicStats,
)
from app.services.learning.user_activity_service import user_activity_service

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.post("/events/batch", response_model=AnalyticsBatchResponse)
async def batch_events(
    payload: AnalyticsBatchRequest,
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
):
    if len(payload.events) > 50:
        raise HTTPException(status_code=400, detail="max 50 events per request")

    return await user_activity_service.ingest_events(
        db,
        current_user_id,
        payload.events,
    )


@router.get("/events")
async def get_events(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    module: Optional[str] = Query(default=None),
    start_at: Optional[datetime] = Query(default=None),
    end_at: Optional[datetime] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
) -> List[Dict[str, Any]]:
    rows = await user_activity_service.list_events(
        db,
        user_id=current_user_id,
        limit=limit,
        offset=offset,
        module=module,
        start_at=start_at,
        end_at=end_at,
    )

    return [
        {
            "id": row.id,
            "event_name": row.event_name,
            "module": row.module,
            "action": row.action,
            "source": row.source,
            "source_type": row.source_type,
            "content_id": row.content_id,
            "session_id": row.session_id,
            "duration_ms": row.duration_ms,
            "position_seconds": row.position_seconds,
            "count": row.count,
            "success": row.success,
            "error_code": row.error_code,
            "event_version": row.event_version,
            "client_event_id": row.client_event_id,
            "dedupe_key": row.dedupe_key,
            "attributes": row.attributes,
            "occurred_at": row.occurred_at,
            "received_at": row.received_at,
        }
        for row in rows
    ]


@router.get("/stats/basic", response_model=UserActivityBasicStats)
async def get_basic_stats(
    days: int = Query(default=14, ge=1, le=365),
    db: AsyncSession = Depends(get_db),
    current_user_id: str = Depends(get_current_user_id),
):
    return await user_activity_service.get_basic_stats(
        db,
        user_id=current_user_id,
        days=days,
    )
