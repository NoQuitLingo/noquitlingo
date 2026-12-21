from __future__ import annotations

import json
import logging
import re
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
from app.services.core.cache_invalidation import invalidate_review_study_time

logger = logging.getLogger(__name__)


class UserActivityService:
    MAX_ATTRIBUTES_BYTES = 4096
    REVIEW_ACTIVE_DELTA_EVENT = "review_active_delta"
    REVIEW_ACTIVE_DELTA_MAX_MS = 60_000
    REVIEW_ACTIVE_SESSION_ID = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
    REVIEW_ACTIVE_FLUSH_REASONS = {
        "heartbeat",
        "item_change",
        "hidden",
        "background",
        "route_exit",
        "unmount",
        "manual",
    }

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
        if event.event_name == self.REVIEW_ACTIVE_DELTA_EVENT:
            return self._review_active_delta_is_valid(event)
        return True, None

    def _review_active_delta_is_valid(
        self, event: AnalyticsEventInput
    ) -> tuple[bool, str | None]:
        if event.module != "review":
            return False, "review_active_delta module must be review"
        if event.action != "active_delta":
            return False, "review_active_delta action must be active_delta"
        if event.event_version != 2:
            return False, "review_active_delta event_version must be 2"
        if event.source not in {"web", "mobile", "desktop"}:
            return False, "review_active_delta source is invalid"
        if event.source_type != "review":
            return False, "review_active_delta source_type must be review"
        if not (event.content_id or "").strip():
            return False, "review_active_delta content_id is required"
        session_id = (event.session_id or "").strip()
        if not self.REVIEW_ACTIVE_SESSION_ID.fullmatch(session_id):
            return False, "review_active_delta session_id is invalid"
        if (
            event.duration_ms is None
            or event.duration_ms < 1
            or event.duration_ms > self.REVIEW_ACTIVE_DELTA_MAX_MS
        ):
            return False, "review_active_delta duration_ms is out of bounds"

        sequence = event.attributes.get("sequence")
        if type(sequence) is not int or sequence < 1 or sequence > 2_147_483_647:
            return False, "review_active_delta sequence is invalid"
        expected_dedupe_key = f"review-active-v2:{session_id}:{sequence}"
        if event.dedupe_key != expected_dedupe_key:
            return False, "review_active_delta dedupe_key does not match sequence"
        if event.client_event_id != expected_dedupe_key:
            return False, "review_active_delta client_event_id does not match sequence"
        review_kind = event.attributes.get("review_kind")
        modes = ("due", "new") if review_kind == "podcast_clip" else ("due", "random")
        if event.attributes.get("review_mode") not in modes:
            return False, "review_active_delta review_mode is invalid"

        if "review_kind" in event.attributes:
            if review_kind not in ("sentence", "article", "podcast_clip"):
                return False, "review_active_delta review_kind is invalid"

            review_item_id = event.attributes.get("review_item_id")
            if not isinstance(review_item_id, str) or not review_item_id.strip():
                return False, "review_active_delta review_item_id is required"
            if review_item_id != event.content_id:
                return False, "review_active_delta review_item_id must match content_id"

            original_source_type = event.attributes.get("source_type")
            if (
                not isinstance(original_source_type, str)
                or not original_source_type.strip()
            ):
                return False, "review_active_delta source_type context is required"
            original_source_id = event.attributes.get("source_id")
            if (
                not isinstance(original_source_id, str)
                or not original_source_id.strip()
            ):
                return False, "review_active_delta source_id context is required"
            if not (event.source_id or "").strip():
                return False, "review_active_delta source_id is required"
            if event.source_id != original_source_id:
                return False, "review_active_delta source_id context does not match"

            if review_kind in ("article", "podcast_clip"):
                review_session_id = event.attributes.get("review_session_id")
                if (
                    not isinstance(review_session_id, str)
                    or not review_session_id.strip()
                ):
                    return False, "review_active_delta review_session_id is required"

        if event.attributes.get("flush_reason") not in self.REVIEW_ACTIVE_FLUSH_REASONS:
            return False, "review_active_delta flush_reason is invalid"
        if type(event.attributes.get("foreground")) is not bool:
            return False, "review_active_delta foreground must be boolean"
        if type(event.attributes.get("idle")) is not bool:
            return False, "review_active_delta idle must be boolean"
        if event.attributes.get("timing_authority") != "review_active_v2":
            return False, "review_active_delta timing_authority is invalid"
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
        contains_review_active_delta = False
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
                    "source_id": event.source_id,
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
            contains_review_active_delta = (
                contains_review_active_delta
                or event.event_name == self.REVIEW_ACTIVE_DELTA_EVENT
            )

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
                if contains_review_active_delta:
                    try:
                        await invalidate_review_study_time(user_id)
                    except Exception:
                        logger.warning(
                            "Failed to invalidate Review study-time cache",
                            exc_info=True,
                        )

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
