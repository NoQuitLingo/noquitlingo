from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException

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
        self.rollback_calls = 0
        self.events = []

    async def execute(self, _stmt):
        return SimpleNamespace(
            scalar_one=lambda: self.row,
            scalar_one_or_none=lambda: self.row,
        )

    async def flush(self):
        self.flush_calls += 1

    async def commit(self):
        self.commit_calls += 1
        self.events.append("commit")

    async def rollback(self):
        self.rollback_calls += 1
        self.events.append("rollback")


@pytest.fixture
def activity_db(monkeypatch):
    db = _FakeDb()

    async def _local_mutation(actual_db, **kwargs):
        assert actual_db is db
        assert kwargs["commit"] is False
        assert kwargs["user_id"] == "u1"
        assert kwargs["mutation_class"] == "append_only_event"
        assert kwargs["domain"] == "content"
        assert kwargs["entity_type"] == "content_activity"
        db.events.append("local_mutation")

    async def _invalidate(user_id):
        assert user_id == "u1"
        db.events.append("invalidate")

    monkeypatch.setattr(
        router, "record_desktop_local_mutation_if_enabled", _local_mutation
    )
    monkeypatch.setattr(router, "invalidate_statistics", _invalidate)
    return db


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
            last_activity_at=updated_at,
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
async def test_get_pdf_progress_filters_by_active_document_revision(monkeypatch):
    current_revision = "sha256:" + "a" * 64
    get_calls = []

    async def _resolve_metadata(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="pdf:book:0",
            progress_unit="page",
            total=3,
        )

    async def _resolve_pdf(_db, *, user_id: str, item_reference: str):
        return router.content_index_query_service.IndexedPdfResource(
            filename="book.pdf",
            document_revision=current_revision,
            source_size_bytes=10,
            source_mtime_ns=20,
            page_count=3,
        )

    async def _get(_db, **kwargs):
        get_calls.append(kwargs)
        return None

    monkeypatch.setattr(
        router.content_progress_service,
        "resolve_content_unit_progress_metadata",
        _resolve_metadata,
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_pdf_resource",
        _resolve_pdf,
    )
    monkeypatch.setattr(router.content_progress_service, "get_content_progress", _get)

    payload = await router.get_content_progress(
        source_type="pdf",
        source_id="pdf:book:0",
        user_id="u1",
        db=cast(Any, object()),
    )
    assert payload.document_revision == current_revision
    assert payload.anchor is None
    assert get_calls == [
        {
            "user_id": "u1",
            "source_type": "pdf",
            "source_id": "pdf:book:0",
            "document_revision": current_revision,
        }
    ]

    with pytest.raises(HTTPException) as stale:
        await router.get_content_progress(
            source_type="pdf",
            source_id="pdf:book:0",
            document_revision="sha256:" + "b" * 64,
            user_id="u1",
            db=cast(Any, object()),
        )
    assert stale.value.status_code == 409
    assert stale.value.code == "pdf.revision.changed"
    assert len(get_calls) == 1


@pytest.mark.asyncio
async def test_put_pdf_progress_requires_and_validates_document_revision(monkeypatch):
    current_revision = "sha256:" + "a" * 64
    save_calls = []

    async def _resolve_pdf(_db, *, user_id: str, item_reference: str):
        assert user_id == "u1"
        assert item_reference == "book"
        return router.content_index_query_service.IndexedPdfResource(
            filename="book.pdf",
            document_revision=current_revision,
            source_size_bytes=10,
            source_mtime_ns=20,
            page_count=3,
        )

    async def _lock_pdf(
        _db,
        *,
        user_id: str,
        item_reference: str,
        expected_revision: str,
    ):
        assert expected_revision == current_revision
        return await _resolve_pdf(
            _db,
            user_id=user_id,
            item_reference=item_reference,
        )

    async def _save(_db, **kwargs):
        save_calls.append(kwargs)
        return SimpleNamespace(
            source_type="pdf",
            source_id="pdf:book:0",
            anchor_kind="page",
            anchor_index=1,
            last_activity_at=None,
        )

    monkeypatch.setattr(
        router.content_index_query_service,
        "resolve_indexed_pdf_resource",
        _resolve_pdf,
    )
    monkeypatch.setattr(
        router.content_index_query_service,
        "lock_indexed_pdf_revision",
        _lock_pdf,
    )
    monkeypatch.setattr(router.content_progress_service, "save_content_progress", _save)

    with pytest.raises(HTTPException) as missing:
        await router.put_content_progress(
            ContentProgressRequest(
                source_type="pdf",
                source_id="pdf:book:0",
                anchor=ContentAnchor(kind="page", index=1),
            ),
            user_id="u1",
            db=cast(Any, object()),
        )
    assert missing.value.status_code == 422
    assert missing.value.code == "pdf.revision.required"

    with pytest.raises(HTTPException) as stale:
        await router.put_content_progress(
            ContentProgressRequest(
                source_type="pdf",
                source_id="pdf:book:0",
                document_revision="sha256:" + "b" * 64,
                anchor=ContentAnchor(kind="page", index=1),
            ),
            user_id="u1",
            db=cast(Any, object()),
        )
    assert stale.value.status_code == 409
    assert stale.value.code == "pdf.revision.changed"
    assert save_calls == []

    payload = await router.put_content_progress(
        ContentProgressRequest(
            source_type="pdf",
            source_id="pdf:book:0",
            document_revision=current_revision,
            anchor=ContentAnchor(kind="page", index=1),
        ),
        user_id="u1",
        db=cast(Any, object()),
    )
    assert payload.document_revision == current_revision
    assert save_calls == [
        {
            "user_id": "u1",
            "source_type": "pdf",
            "source_id": "pdf:book:0",
            "anchor": ContentAnchor(kind="page", index=1),
            "document_revision": current_revision,
        }
    ]


@pytest.mark.asyncio
async def test_post_content_activity_records_delta(monkeypatch, activity_db):
    calls = []

    async def _record(_db, **kwargs):
        assert _db is activity_db
        activity_db.events.append("record")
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
        db=cast(Any, activity_db),
    )

    assert payload == {"status": "ok"}
    assert activity_db.events == ["record", "local_mutation", "commit", "invalidate"]
    assert activity_db.commit_calls == 1
    assert activity_db.rollback_calls == 0
    assert calls == [
        {
            "commit": False,
            "user_id": "u1",
            "source_type": "epub",
            "source_id": "epub:stable:2",
            "mode": "reading",
            "local_date": date(2026, 4, 30),
            "active_seconds_delta": 30,
        }
    ]


@pytest.mark.asyncio
async def test_post_comic_activity_forwards_page_source_contract(
    monkeypatch, activity_db
):
    calls = []

    async def _record(_db, **kwargs):
        assert _db is activity_db
        activity_db.events.append("record")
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
        db=cast(Any, activity_db),
    )

    assert payload == {"status": "ok"}
    assert activity_db.events == ["record", "local_mutation", "commit", "invalidate"]
    assert activity_db.commit_calls == 1
    assert activity_db.rollback_calls == 0
    assert calls == [
        {
            "commit": False,
            "user_id": "u1",
            "source_type": "comic",
            "source_id": "comic:comic-id:0",
            "mode": "reading",
            "local_date": date(2026, 4, 30),
            "active_seconds_delta": 30,
        }
    ]


@pytest.mark.asyncio
async def test_post_youtube_activity_forwards_fixed_activity_identity(
    monkeypatch, activity_db
):
    calls = []

    async def _record(_db, **kwargs):
        assert _db is activity_db
        activity_db.events.append("record")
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
        db=cast(Any, activity_db),
    )

    assert payload == {"status": "ok"}
    assert activity_db.events == ["record", "local_mutation", "commit", "invalidate"]
    assert activity_db.commit_calls == 1
    assert activity_db.rollback_calls == 0
    assert calls == [
        {
            "commit": False,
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
async def test_put_content_progress_completion_does_not_enroll_review(monkeypatch):
    row = SimpleNamespace(
        source_type="epub",
        source_id="epub:stable:0",
        anchor_kind="sentence",
        anchor_index=0,
        updated_at=None,
    )
    db = _FakeDb(row)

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
