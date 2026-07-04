from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Any, Sequence

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.upsert import insert_for_session, on_conflict_do_nothing_for_session
from app.models.learning.analytics_schemas import (
    AnalyticsBatchResponse,
    AnalyticsEventInput,
    UserActivityBasicStats,
)
from app.models.learning.learning_orm import UserActionEvent
from app.core.datetime_utils import ensure_utc_datetime, utc_now


class UserActivityService:
    MAX_ATTRIBUTES_BYTES = 4096

    def _normalize_timestamp(self, value: datetime | None) -> datetime | None:
        return ensure_utc_datetime(value)

    def _event_is_valid(self, event: AnalyticsEventInput) -> tuple[bool, str | None]:
        if not event.event_name.strip():
            return False, "event_name is required"
        if not event.module.strip():
            return False, "module is required"
        if not event.action.strip():
            return False, "action is required"
        if not event.source.strip():
            return False, "source is required"
        if (
            len(json.dumps(event.attributes, ensure_ascii=True))
            > self.MAX_ATTRIBUTES_BYTES
        ):
            return False, "attributes exceeds size limit"
        return True, None

    async def ingest_events(
        self,
        db: AsyncSession,
        user_id: str,
        events: Sequence[AnalyticsEventInput],
    ) -> AnalyticsBatchResponse:
        response = AnalyticsBatchResponse()
        if not events:
            return response

        pending_keys: set[str] = set()
        rows_to_insert: list[dict] = []
        for event in events:
            is_valid, error = self._event_is_valid(event)
            if not is_valid:
                response.rejected += 1
                if error:
                    response.errors.append(error)
                continue

            if event.dedupe_key in pending_keys:
                response.deduped += 1
                continue

            rows_to_insert.append(
                {
                    "user_id": user_id,
                    "event_name": event.event_name,
                    "module": event.module,
                    "action": event.action,
                    "source": event.source,
                    "source_type": event.source_type,
                    "content_id": event.content_id,
                    "session_id": event.session_id,
                    "duration_ms": event.duration_ms,
                    "position_seconds": event.position_seconds,
                    "count": event.count,
                    "success": event.success,
                    "error_code": event.error_code,
                    "event_version": event.event_version,
                    "client_event_id": event.client_event_id,
                    "dedupe_key": event.dedupe_key,
                    "attributes": event.attributes,
                    "occurred_at": self._normalize_timestamp(event.occurred_at),
                }
            )
            pending_keys.add(event.dedupe_key)

        if rows_to_insert:
            stmt = insert_for_session(db, UserActionEvent).values(rows_to_insert)
            stmt = on_conflict_do_nothing_for_session(
                stmt,
                db,
                constraint="uq_user_action_events_user_dedupe",
                index_elements=[UserActionEvent.user_id, UserActionEvent.dedupe_key],
            )
            result = await db.execute(stmt)
            result_any: Any = result
            inserted_count = int(result_any.rowcount or 0)
            response.accepted += inserted_count
            response.deduped += len(rows_to_insert) - inserted_count
            if inserted_count > 0:
                await db.commit()

        return response

    async def list_events(
        self,
        db: AsyncSession,
        user_id: str,
        limit: int = 50,
        offset: int = 0,
        module: str | None = None,
        event_name: str | None = None,
        start_at: datetime | None = None,
        end_at: datetime | None = None,
    ) -> list[UserActionEvent]:
        stmt = self._build_events_query(
            user_id=user_id,
            module=module,
            event_name=event_name,
            start_at=start_at,
            end_at=end_at,
        )

        stmt = (
            stmt.order_by(desc(UserActionEvent.occurred_at)).offset(offset).limit(limit)
        )
        result = await db.execute(stmt)
        return list(result.scalars().all())

    async def count_events(
        self,
        db: AsyncSession,
        user_id: str,
        module: str | None = None,
        event_name: str | None = None,
        start_at: datetime | None = None,
        end_at: datetime | None = None,
    ) -> int:
        stmt = self._build_events_query(
            user_id=user_id,
            module=module,
            event_name=event_name,
            start_at=start_at,
            end_at=end_at,
        ).with_only_columns(func.count(UserActionEvent.id))
        result = await db.execute(stmt)
        return int(result.scalar() or 0)

    def _build_events_query(
        self,
        user_id: str,
        module: str | None,
        event_name: str | None,
        start_at: datetime | None,
        end_at: datetime | None,
    ):
        stmt = select(UserActionEvent).where(UserActionEvent.user_id == user_id)
        if module:
            stmt = stmt.where(UserActionEvent.module == module)
        if event_name:
            stmt = stmt.where(UserActionEvent.event_name == event_name)
        if start_at:
            stmt = stmt.where(
                UserActionEvent.occurred_at >= self._normalize_timestamp(start_at)
            )
        if end_at:
            stmt = stmt.where(
                UserActionEvent.occurred_at <= self._normalize_timestamp(end_at)
            )
        return stmt

    async def get_basic_stats(
        self,
        db: AsyncSession,
        user_id: str,
        days: int = 14,
    ) -> UserActivityBasicStats:
        start_at = utc_now() - timedelta(days=max(days, 1))
        stmt = select(UserActionEvent).where(
            UserActionEvent.user_id == user_id,
            UserActionEvent.occurred_at >= start_at,
        )
        result = await db.execute(stmt)
        rows = list(result.scalars().all())

        module_counts: dict[str, int] = {}
        active_dates: set[str] = set()
        for row in rows:
            module_counts[row.module] = module_counts.get(row.module, 0) + 1
            active_dates.add(row.occurred_at.date().isoformat())

        return UserActivityBasicStats(
            total_events=len(rows),
            module_counts=module_counts,
            active_days=len(active_dates),
        )


user_activity_service = UserActivityService()
