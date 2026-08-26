from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sqlalchemy.dialects import sqlite
from sqlalchemy.sql.dml import Insert
from sqlalchemy.sql import Select

from app.models.learning.analytics_schemas import AnalyticsEventInput
from app.services.learning import user_activity_service as user_activity_service_module
from app.services.learning.user_activity_service import UserActivityService


class _ScalarList:
    def __init__(self, values):
        self._values = values

    def all(self):
        return self._values


class _ExecResult:
    def __init__(self, *, scalars_all=None):
        self._scalars_all = scalars_all or []

    def scalars(self):
        return _ScalarList(self._scalars_all)


class _FakeDB:
    def __init__(self, dialect_name: str = "postgresql"):
        self.added = []
        self.commits = 0
        self._rows = []
        self.duplicate_keys_to_skip = set()
        self.statements = []
        self.bind = SimpleNamespace(dialect=SimpleNamespace(name=dialect_name))

    async def execute(self, stmt: Any):
        self.statements.append(stmt)
        if isinstance(stmt, Select):
            return _ExecResult(scalars_all=list(self._rows))

        if isinstance(stmt, Insert):
            raw_values = getattr(stmt, "_multi_values", None) or []
            values = cast(list[dict[Any, Any]], raw_values[0] if raw_values else [])
            inserted = 0
            for value in values:
                normalized = {
                    (key.key if hasattr(key, "key") else str(key)): val
                    for key, val in value.items()
                }
                dedupe_key = normalized.get("dedupe_key")
                if dedupe_key in self.duplicate_keys_to_skip:
                    continue
                self._rows.append(SimpleNamespace(**normalized))
                inserted += 1

            return type("InsertResult", (), {"rowcount": inserted})()

        raise AssertionError(f"Unexpected statement type: {type(stmt)!r}")

    def add(self, obj):
        self.added.append(obj)
        self._rows.append(obj)

    async def commit(self):
        self.commits += 1


@pytest.mark.asyncio
async def test_ingest_events_dedupes_same_dedupe_key():
    db = _FakeDB()
    service = UserActivityService()

    now = datetime.utcnow()
    event = AnalyticsEventInput(
        event_name="reading_word_click",
        module="reading",
        action="click",
        source="web",
        dedupe_key="dup-1",
        occurred_at=now,
    )

    result = await service.ingest_events(cast(Any, db), "u1", [event, event])

    assert result.accepted == 1
    assert result.deduped == 1
    assert result.rejected == 0
    assert db.commits == 1


@pytest.mark.asyncio
async def test_ingest_events_rejects_invalid_event_name():
    db = _FakeDB()
    service = UserActivityService()

    now = datetime.utcnow()
    invalid = AnalyticsEventInput(
        event_name="",
        module="reading",
        action="click",
        source="web",
        dedupe_key="bad-1",
        occurred_at=now,
    )

    result = await service.ingest_events(cast(Any, db), "u1", [invalid])

    assert result.accepted == 0
    assert result.rejected == 1
    assert result.deduped == 0


@pytest.mark.asyncio
async def test_ingest_review_active_delta_validates_contract_and_invalidates_stats(
    monkeypatch,
):
    db = _FakeDB()
    service = UserActivityService()
    invalidated_users: list[str] = []

    async def invalidate_review_study_time(user_id: str) -> None:
        invalidated_users.append(user_id)

    monkeypatch.setattr(
        user_activity_service_module,
        "invalidate_review_study_time",
        invalidate_review_study_time,
    )
    event = AnalyticsEventInput(
        event_name="review_active_delta",
        event_version=2,
        module="review",
        action="active_delta",
        source="web",
        source_type="review",
        content_id="101",
        session_id="review-session-1",
        duration_ms=5_000,
        client_event_id="review-active-v2:review-session-1:1",
        dedupe_key="review-active-v2:review-session-1:1",
        attributes={
            "sequence": 1,
            "review_mode": "due",
            "flush_reason": "heartbeat",
            "foreground": True,
            "idle": False,
            "timing_authority": "review_active_v2",
        },
        occurred_at=datetime.utcnow(),
    )

    result = await service.ingest_events(cast(Any, db), "u1", [event])
    db.duplicate_keys_to_skip.add(event.dedupe_key)
    retry = await service.ingest_events(cast(Any, db), "u1", [event])

    assert result.accepted == 1
    assert result.rejected == 0
    assert retry.accepted == 0
    assert retry.deduped == 1
    assert db._rows[0].duration_ms == 5_000
    assert invalidated_users == ["u1"]


@pytest.mark.asyncio
@pytest.mark.parametrize("review_kind", ["sentence", "article"])
async def test_ingest_enriched_review_active_delta_preserves_resource_identity(
    monkeypatch,
    review_kind,
):
    db = _FakeDB()
    service = UserActivityService()

    async def invalidate_review_study_time(_user_id: str) -> None:
        return None

    monkeypatch.setattr(
        user_activity_service_module,
        "invalidate_review_study_time",
        invalidate_review_study_time,
    )
    attributes = {
        "sequence": 3,
        "review_kind": review_kind,
        "review_mode": "due",
        "review_item_id": "321",
        "source_type": "epub",
        "source_id": "epub:book@u7:4",
        "flush_reason": "heartbeat",
        "foreground": True,
        "idle": False,
        "timing_authority": "review_active_v2",
    }
    if review_kind == "article":
        attributes["review_session_id"] = "908"

    event = AnalyticsEventInput(
        event_name="review_active_delta",
        event_version=2,
        module="review",
        action="active_delta",
        source="mobile",
        source_type="review",
        source_id="epub:book@u7:4",
        content_id="321",
        session_id="timing-session-1",
        duration_ms=5_000,
        client_event_id="review-active-v2:timing-session-1:3",
        dedupe_key="review-active-v2:timing-session-1:3",
        attributes=attributes,
        occurred_at=datetime.now(UTC),
    )

    result = await service.ingest_events(cast(Any, db), "u1", [event])

    assert result.accepted == 1
    assert result.rejected == 0
    assert db._rows[0].source_type == "review"
    assert db._rows[0].source_id == "epub:book@u7:4"
    assert db._rows[0].attributes["review_kind"] == review_kind


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("changes", "expected_error"),
    [
        (
            {"source_id": "epub:other"},
            "source_id",
        ),
        (
            {"attributes.review_item_id": "999"},
            "review_item_id",
        ),
        (
            {"attributes.review_session_id": None},
            "review_session_id",
        ),
        (
            {"attributes.review_kind": "podcast"},
            "review_kind",
        ),
    ],
)
async def test_ingest_enriched_review_active_delta_rejects_mismatched_context(
    changes,
    expected_error,
):
    payload = {
        "event_name": "review_active_delta",
        "event_version": 2,
        "module": "review",
        "action": "active_delta",
        "source": "mobile",
        "source_type": "review",
        "source_id": "epub:book@u7:4",
        "content_id": "321",
        "session_id": "timing-session-1",
        "duration_ms": 5_000,
        "client_event_id": "review-active-v2:timing-session-1:3",
        "dedupe_key": "review-active-v2:timing-session-1:3",
        "attributes": {
            "sequence": 3,
            "review_kind": "article",
            "review_mode": "due",
            "review_item_id": "321",
            "review_session_id": "908",
            "source_type": "epub",
            "source_id": "epub:book@u7:4",
            "flush_reason": "heartbeat",
            "foreground": True,
            "idle": False,
            "timing_authority": "review_active_v2",
        },
        "occurred_at": datetime.now(UTC),
    }
    for path, value in changes.items():
        if path.startswith("attributes."):
            payload["attributes"][path.removeprefix("attributes.")] = value
        else:
            payload[path] = value

    result = await UserActivityService().ingest_events(
        cast(Any, _FakeDB()),
        "u1",
        [AnalyticsEventInput(**payload)],
    )

    assert result.accepted == 0
    assert result.rejected == 1
    assert any(expected_error in error for error in result.errors)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("changes", "expected_error"),
    [
        ({"duration_ms": 0}, "duration_ms"),
        ({"duration_ms": 60_001}, "duration_ms"),
        ({"session_id": None}, "session_id"),
        ({"event_version": 1}, "event_version"),
        ({"action": "heartbeat"}, "action"),
        (
            {
                "attributes": {
                    "sequence": 1,
                    "review_mode": "random",
                    "flush_reason": "background",
                    "foreground": False,
                    "idle": False,
                }
            },
            "timing_authority",
        ),
    ],
)
async def test_ingest_review_active_delta_rejects_invalid_authority_contract(
    changes,
    expected_error,
):
    payload = {
        "event_name": "review_active_delta",
        "event_version": 2,
        "module": "review",
        "action": "active_delta",
        "source": "mobile",
        "source_type": "review",
        "content_id": "101",
        "session_id": "review-session-1",
        "duration_ms": 5_000,
        "client_event_id": "review-active-v2:review-session-1:1",
        "dedupe_key": "review-active-v2:review-session-1:1",
        "attributes": {
            "sequence": 1,
            "review_mode": "random",
            "flush_reason": "background",
            "foreground": False,
            "idle": False,
            "timing_authority": "review_active_v2",
        },
        "occurred_at": datetime.utcnow(),
    }
    payload.update(changes)
    event = AnalyticsEventInput(**payload)

    result = await UserActivityService().ingest_events(
        cast(Any, _FakeDB()), "u1", [event]
    )

    assert result.accepted == 0
    assert result.rejected == 1
    assert any(expected_error in error for error in result.errors)


@pytest.mark.asyncio
async def test_list_events_and_basic_stats_returns_user_scoped_data():
    db = _FakeDB()
    service = UserActivityService()
    now = datetime.utcnow()

    events = [
        AnalyticsEventInput(
            event_name="reading_session_start",
            module="reading",
            action="start",
            source="web",
            dedupe_key="r-1",
            occurred_at=now - timedelta(hours=2),
        ),
        AnalyticsEventInput(
            event_name="podcast_seek",
            module="podcast",
            action="seek",
            source="web",
            dedupe_key="p-1",
            occurred_at=now - timedelta(hours=1),
        ),
    ]

    await service.ingest_events(cast(Any, db), "u1", events)

    listed = await service.list_events(cast(Any, db), "u1", limit=20, offset=0)
    assert len(listed) == 2

    stats = await service.get_basic_stats(cast(Any, db), "u1", days=7)
    assert stats.total_events == 2
    assert stats.module_counts["reading"] == 1
    assert stats.module_counts["podcast"] == 1


@pytest.mark.asyncio
async def test_ingest_events_counts_db_conflicts_as_deduped():
    db = _FakeDB()
    db.duplicate_keys_to_skip.add("dup-existing")
    service = UserActivityService()
    now = datetime.utcnow()

    event = AnalyticsEventInput(
        event_name="reading_word_click",
        module="reading",
        action="click",
        source="web",
        dedupe_key="dup-existing",
        occurred_at=now,
    )

    result = await service.ingest_events(cast(Any, db), "u1", [event])

    assert result.accepted == 0
    assert result.deduped == 1
    assert result.rejected == 0
    assert db.commits == 0


@pytest.mark.asyncio
async def test_ingest_events_preserves_podcast_intensive_control_fields():
    db = _FakeDB()
    service = UserActivityService()
    now = datetime.utcnow()

    event = AnalyticsEventInput(
        event_name="podcast_intensive_control",
        event_version=1,
        module="podcast",
        action="seek_backward",
        source="web",
        source_type="podcast",
        content_id="42",
        session_id="9001",
        position_seconds=118.5,
        dedupe_key="example-test-token-84eec865b2f9",  # gitleaks:allow -- synthetic event ID
        attributes={
            "input_method": "keyboard",
            "key": "ArrowLeft",
            "from_position_seconds": 120.5,
            "to_position_seconds": 118.5,
            "repeat_count": 2,
        },
        occurred_at=now,
    )

    result = await service.ingest_events(cast(Any, db), "u1", [event])
    listed = await service.list_events(
        cast(Any, db),
        "u1",
        limit=20,
        offset=0,
        module="podcast",
        event_name="podcast_intensive_control",
    )

    assert result.accepted == 1
    assert listed[0].event_name == "podcast_intensive_control"
    assert listed[0].action == "seek_backward"
    assert listed[0].source_type == "podcast"
    assert listed[0].content_id == "42"
    assert listed[0].session_id == "9001"
    assert listed[0].position_seconds == 118.5
    assert listed[0].attributes["repeat_count"] == 2


@pytest.mark.asyncio
async def test_ingest_events_normalizes_timezone_aware_occurred_at():
    db = _FakeDB()
    service = UserActivityService()
    aware_now = datetime(2026, 3, 9, 13, 25, 19, tzinfo=UTC)

    event = AnalyticsEventInput(
        event_name="reading_session_start",
        module="reading",
        action="start",
        source="web",
        dedupe_key="aware-1",
        occurred_at=aware_now,
    )

    result = await service.ingest_events(cast(Any, db), "u1", [event])

    assert result.accepted == 1
    assert db._rows[0].occurred_at.tzinfo is UTC
    assert db._rows[0].occurred_at == aware_now.astimezone(UTC)


@pytest.mark.asyncio
async def test_ingest_events_uses_sqlite_conflict_target_for_sqlite_sessions():
    db = _FakeDB(dialect_name="sqlite")
    service = UserActivityService()
    event = AnalyticsEventInput(
        event_name="reading_session_start",
        module="reading",
        action="start",
        source="desktop",
        dedupe_key="sqlite-1",
        occurred_at=datetime.utcnow(),
    )

    result = await service.ingest_events(cast(Any, db), "u1", [event])

    assert result.accepted == 1
    sql = str(db.statements[0].compile(dialect=sqlite.dialect()))
    assert "ON CONFLICT (user_id, dedupe_key)" in sql
    assert "ON CONSTRAINT" not in sql
