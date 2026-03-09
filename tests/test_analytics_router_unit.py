from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.models.learning.analytics_schemas import (
    AnalyticsBatchRequest,
    AnalyticsBatchResponse,
    AnalyticsEventInput,
    UserActivityBasicStats,
)
from app.api.routers.learning import analytics as router


class _FakeService:
    def __init__(self):
        self.ingested = []

    async def ingest_events(self, _db, user_id, events):
        self.ingested.append((user_id, events))
        return AnalyticsBatchResponse(accepted=len(events), deduped=0, rejected=0)

    async def list_events(self, _db, user_id, **_kwargs):
        now = datetime.utcnow()
        return [
            SimpleNamespace(
                id=1,
                event_name="reading_word_click",
                module="reading",
                action="click",
                source="web",
                source_type=None,
                content_id=None,
                session_id=None,
                duration_ms=None,
                position_seconds=None,
                count=None,
                success=None,
                error_code=None,
                event_version=1,
                client_event_id=None,
                dedupe_key="k-1",
                attributes={},
                occurred_at=now,
                received_at=now,
            )
        ]

    async def get_basic_stats(self, _db, user_id, days=14):
        return UserActivityBasicStats(total_events=3, module_counts={"reading": 3})


@pytest.mark.asyncio
async def test_batch_events_rejects_over_limit(monkeypatch):
    now = datetime.utcnow()
    events = [
        AnalyticsEventInput(
            event_name="reading_word_click",
            module="reading",
            action="click",
            source="web",
            dedupe_key=f"k-{i}",
            occurred_at=now,
        )
        for i in range(51)
    ]
    payload = AnalyticsBatchRequest(events=events)
    user_id = "u1"

    with pytest.raises(HTTPException) as exc:
        await router.batch_events(payload, db=object(), current_user_id=user_id)

    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_batch_events_and_queries(monkeypatch):
    svc = _FakeService()
    monkeypatch.setattr(router, "user_activity_service", svc)

    now = datetime.utcnow()
    payload = AnalyticsBatchRequest(
        events=[
            AnalyticsEventInput(
                event_name="reading_word_click",
                module="reading",
                action="click",
                source="web",
                dedupe_key="k-1",
                occurred_at=now,
            )
        ]
    )
    user_id = "u1"

    batch = await router.batch_events(payload, db=object(), current_user_id=user_id)
    assert batch.accepted == 1

    events = await router.get_events(db=object(), current_user_id=user_id)
    assert events[0]["event_name"] == "reading_word_click"

    stats = await router.get_basic_stats(days=14, db=object(), current_user_id=user_id)
    assert stats.total_events == 3
