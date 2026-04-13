from __future__ import annotations

from datetime import timedelta
from typing import Any, Dict, Optional

from app.core.db import get_db_context
from app.core.datetime_utils import utc_now
from app.services.learning.user_activity_service import user_activity_service


class UserActivityQueryService:
    async def get_timeline_summary(
        self,
        user_id: str,
        days: int = 14,
        module: Optional[str] = None,
        limit: int = 20,
    ) -> Dict[str, Any]:
        bounded_days = max(1, min(days, 365))
        start_at = utc_now() - timedelta(days=bounded_days)

        async with get_db_context() as db:
            stats = await user_activity_service.get_basic_stats(
                db, user_id, bounded_days
            )
            events = await user_activity_service.list_events(
                db,
                user_id=user_id,
                module=module,
                start_at=start_at,
                limit=limit,
                offset=0,
            )

        recent_events = [
            {
                "event_name": row.event_name,
                "module": row.module,
                "action": row.action,
                "occurred_at": row.occurred_at.isoformat(),
                "content_id": row.content_id,
            }
            for row in events
        ]

        return {
            "days": bounded_days,
            "total_events": stats.total_events,
            "module_counts": stats.module_counts,
            "active_days": stats.active_days,
            "recent_events": recent_events,
        }


user_activity_query_service = UserActivityQueryService()
