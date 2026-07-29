from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest

from app.api.routers.content_interfaces import content_progress as router
from app.models.content.content_schemas import (
    ContentActivityRequest,
    ContentAnchor,
    ContentProgressRequest,
)
from app.services.content.core import content_progress_service as service


class _FakeDb:
    def __init__(self, row=None):
        self.row = row or SimpleNamespace(
            source_type="epub",
            source_id="epub:stable:0",
            anchor_kind="sentence",
            anchor_index=0,
            updated_at=None,
        )
        self.flush_calls = 0
        self.commit_calls = 0

    async def execute(self, _stmt):
        return SimpleNamespace(
            scalar_one=lambda: self.row,
            scalar_one_or_none=lambda: self.row,
        )

    async def flush(self):
        self.flush_calls += 1

    async def commit(self):
        self.commit_calls += 1


async def _noop_progress_cursor(*_args, **_kwargs):
    return SimpleNamespace()


@pytest.mark.asyncio
async def test_get_content_progress_returns_null_anchor(monkeypatch):
    async def _resolve(_db, *, user_id: str, source_type: str, source_id: str):
        assert user_id == "u1"
        assert source_type == "epub"
        assert source_id == "epub:book:0"
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:0",
            progress_unit="sentence",
            total=10,
        )

    async def _get(_db, *, user_id: str, source_type: str, source_id: str):
        assert user_id == "u1"
        assert source_type == "epub"
        assert source_id == "epub:stable-book:0"
        return None

    monkeypatch.setattr(
        router.content_progress_service,
        "resolve_content_unit_progress_metadata",
        _resolve,
    )
    monkeypatch.setattr(router.content_progress_service, "get_content_progress", _get)

    payload = await router.get_content_progress(
        source_type="epub",
        source_id="epub:book:0",
        user_id="u1",
        db=cast(Any, object()),
    )

    assert payload.source_type == "epub"
    assert payload.source_id == "epub:stable-book:0"
    assert payload.anchor is None


@pytest.mark.asyncio
async def test_put_content_progress_saves_anchor(monkeypatch):
    updated_at = datetime(2026, 4, 30, tzinfo=UTC)

    async def _save(_db, *, user_id: str, source_type: str, source_id: str, anchor):
        assert user_id == "u1"
        assert source_id == "epub:alias:2"
        assert anchor == ContentAnchor(kind="sentence", index=4)
        return SimpleNamespace(
            source_type=source_type,
            source_id="epub:stable:2",
            anchor_kind=anchor.kind,
            anchor_index=anchor.index,
            updated_at=updated_at,
        )

    monkeypatch.setattr(router.content_progress_service, "save_content_progress", _save)

    payload = await router.put_content_progress(
        ContentProgressRequest(
            source_type="epub",
            source_id="epub:alias:2",
            anchor=ContentAnchor(kind="sentence", index=4),
        ),
        user_id="u1",
        db=cast(Any, object()),
    )

    assert payload.source_id == "epub:stable:2"
    assert payload.anchor == ContentAnchor(kind="sentence", index=4)
    assert payload.updated_at == updated_at


@pytest.mark.asyncio
async def test_post_content_activity_records_delta(monkeypatch):
    calls = []

    async def _record(_db, **kwargs):
        calls.append(kwargs)
        return SimpleNamespace(active_seconds=30)

    monkeypatch.setattr(
        router.content_progress_service,
        "record_content_activity",
        _record,
    )

    payload = await router.post_content_activity(
        ContentActivityRequest(
            source_type="epub",
            source_id="epub:stable:2",
            mode="reading",
            local_date=date(2026, 4, 30),
            active_seconds_delta=30,
        ),
        user_id="u1",
        db=cast(Any, object()),
    )

    assert payload == {"status": "ok"}
    assert calls == [
        {
            "user_id": "u1",
            "source_type": "epub",
            "source_id": "epub:stable:2",
            "mode": "reading",
            "local_date": date(2026, 4, 30),
            "active_seconds_delta": 30,
        }
    ]


@pytest.mark.asyncio
async def test_post_comic_activity_forwards_page_source_contract(monkeypatch):
    calls = []

    async def _record(_db, **kwargs):
        calls.append(kwargs)
        return SimpleNamespace(active_seconds=30)

    monkeypatch.setattr(
        router.content_progress_service,
        "record_content_activity",
        _record,
    )

    payload = await router.post_content_activity(
        ContentActivityRequest(
            source_type="comic",
            source_id="comic:comic-id:0",
            mode="reading",
            local_date=date(2026, 4, 30),
            active_seconds_delta=30,
        ),
        user_id="u1",
        db=cast(Any, object()),
    )

    assert payload == {"status": "ok"}
    assert calls == [
        {
            "user_id": "u1",
            "source_type": "comic",
            "source_id": "comic:comic-id:0",
            "mode": "reading",
            "local_date": date(2026, 4, 30),
            "active_seconds_delta": 30,
        }
    ]


@pytest.mark.asyncio
async def test_post_youtube_activity_forwards_fixed_activity_identity(monkeypatch):
    calls = []

    async def _record(_db, **kwargs):
        calls.append(kwargs)
        return SimpleNamespace(**kwargs)

    monkeypatch.setattr(
        router.content_progress_service,
        "record_content_activity",
        _record,
    )

    payload = await router.post_content_activity(
        ContentActivityRequest(
            source_type="youtube",
            source_id="youtube",
            mode="youtube",
            local_date=date(2026, 7, 25),
            active_seconds_delta=60,
        ),
        user_id="u1",
        db=cast(Any, object()),
    )

    assert payload == {"status": "ok"}
    assert calls == [
        {
            "user_id": "u1",
            "source_type": "youtube",
            "source_id": "youtube",
            "mode": "youtube",
            "local_date": date(2026, 7, 25),
            "active_seconds_delta": 60,
        }
    ]


@pytest.mark.asyncio
async def test_put_content_progress_bumps_content_cache(monkeypatch):
    row = SimpleNamespace(
        source_type="epub",
        source_id="epub:stable:0",
        anchor_kind="sentence",
        anchor_index=0,
        updated_at=None,
    )
    db = _FakeDb(row)
    bumped = []

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable:0",
            progress_unit="sentence",
            total=10,
        )

    async def _get(_db, **_kwargs):
        return row

    class _CacheService:
        async def bump_version(self, domain: str, user_id: str):
            bumped.append((domain, user_id))
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "get_content_progress", _get)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)

    await service.save_content_progress(
        cast(Any, db),
        user_id="u1",
        source_type="epub",
        source_id="epub:alias:0",
        anchor=ContentAnchor(kind="sentence", index=4),
    )

    assert db.commit_calls == 1
    assert bumped == [("content", "u1")]


@pytest.mark.asyncio
async def test_put_content_progress_completed_enqueue_is_idempotent(monkeypatch):
    row = SimpleNamespace(
        source_type="epub",
        source_id="epub:stable:0",
        anchor_kind="sentence",
        anchor_index=0,
        updated_at=None,
    )
    db = _FakeDb(row)
    enqueued = []

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable:0",
            progress_unit="sentence",
            total=5,
        )

    async def _get(_db, **_kwargs):
        return row

    class _CacheService:
        async def bump_version(self, _domain: str, _user_id: str):
            return 1

    async def _upsert_reading_chapter_item(**kwargs):
        enqueued.append(kwargs)
        return object(), False

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "get_content_progress", _get)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)
    monkeypatch.setattr(
        service.content_review_service,
        "upsert_reading_chapter_item",
        _upsert_reading_chapter_item,
    )

    await service.save_content_progress(
        cast(Any, db),
        user_id="u1",
        source_type="epub",
        source_id="epub:alias:0",
        anchor=ContentAnchor(kind="sentence", index=4),
    )

    assert enqueued == [
        {
            "db": db,
            "user_id": "u1",
            "source_id": "epub:stable:0",
            "title": "epub:stable:0",
            "total_sentences": 5,
        }
    ]
