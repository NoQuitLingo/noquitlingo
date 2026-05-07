from datetime import date
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException
from sqlalchemy.dialects import postgresql

from app.models.content.content_schemas import ContentAnchor
from app.services.content import content_catalog_service
from app.services.content import content_progress_service as service
from app.services.content.content_progress_service import validate_anchor_for_unit


class _FakeEpubProvider:
    def __init__(
        self,
        *,
        book_id: str = "stable-book-id",
        articles: list[dict] | None = None,
    ):
        self._book_id = book_id
        self._articles = articles or []

    def get_book_id(self, filename: str) -> str:
        return self._book_id

    def get_articles(self, filename: str) -> list[dict]:
        return self._articles

    def get_block_sentence_count(self, article: dict) -> int:
        return int(article.get("block_sentence_count") or 0)


class _FakeSourceSubscriptionService:
    def __init__(self, resolved: str | None):
        self._resolved = resolved

    async def resolve_user_accessible_epub_filename(
        self,
        db,
        *,
        user_id: str,
        item_reference: str,
    ) -> str | None:
        return self._resolved


class _EmptyExecuteResult:
    def scalar_one(self):
        return SimpleNamespace(
            source_type="epub",
            source_id="epub:stable-book:2",
            anchor_kind="sentence",
            anchor_index=0,
            active_seconds=30,
            updated_at=None,
        )

    def scalar_one_or_none(self):
        return self.scalar_one()


class _FakeWriteDb:
    def __init__(self):
        self.added = []
        self.statements = []
        self.flush_calls = 0
        self.commit_calls = 0

    async def execute(self, stmt):
        self.statements.append(stmt)
        return _EmptyExecuteResult()

    def add(self, row):
        self.added.append(row)

    async def flush(self):
        self.flush_calls += 1

    async def commit(self):
        self.commit_calls += 1


class _FakeUpsertResult:
    def __init__(self, row):
        self._row = row

    def scalar_one(self):
        return self._row

    def scalar_one_or_none(self):
        return self._row


class _FakeUpsertDb:
    def __init__(self, row):
        self.row = row
        self.statements = []
        self.commit_calls = 0

    async def execute(self, stmt):
        self.statements.append(stmt)
        return _FakeUpsertResult(self.row)

    def add(self, _row):
        raise AssertionError("content progress writes must use conflict-safe upserts")

    async def flush(self):
        raise AssertionError("content progress writes must not rely on read-then-insert")

    async def commit(self):
        self.commit_calls += 1


class _NoReturnedRowResult:
    def scalar_one(self):
        raise AssertionError("no-op upsert should not require a returned row")

    def scalar_one_or_none(self):
        return None


class _NoReturnedRowDb:
    def __init__(self):
        self.statements = []
        self.commit_calls = 0

    async def execute(self, stmt):
        self.statements.append(stmt)
        return _NoReturnedRowResult()

    async def commit(self):
        self.commit_calls += 1


def _compiled_postgres_sql(stmt) -> str:
    return str(stmt.compile(dialect=postgresql.dialect()))


async def _noop_progress_cursor(*_args, **_kwargs):
    return SimpleNamespace()


def test_validate_sentence_anchor_accepts_valid_index():
    validate_anchor_for_unit(
        anchor_kind="sentence",
        anchor_index=3,
        expected_progress_unit="sentence",
        total=10,
    )


def test_validate_anchor_rejects_kind_mismatch():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="page",
            anchor_index=3,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400


def test_validate_anchor_rejects_out_of_range_index():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="sentence",
            anchor_index=10,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_returns_progress_unit_and_total(monkeypatch):
    fake_provider = _FakeEpubProvider(
        articles=[
            {
                "title": "Chapter 1",
                "block_sentence_count": 12,
                "content_profile": "prose",
            }
        ]
    )
    monkeypatch.setattr(service, "EpubProvider", lambda: fake_provider, raising=False)
    monkeypatch.setattr(
        service,
        "source_subscription_service",
        _FakeSourceSubscriptionService("book.epub"),
        raising=False,
    )

    metadata = await service.resolve_content_unit_progress_metadata(
        object(),
        user_id="user-1",
        source_type="epub",
        source_id="epub:book.epub:0",
    )

    assert metadata.progress_unit == "sentence"
    assert metadata.total == 12


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_returns_canonical_source_id(monkeypatch):
    fake_provider = _FakeEpubProvider(
        articles=[{}, {}, {"block_sentence_count": 8, "content_profile": "prose"}]
    )
    monkeypatch.setattr(service, "EpubProvider", lambda: fake_provider, raising=False)
    monkeypatch.setattr(
        service,
        "source_subscription_service",
        _FakeSourceSubscriptionService("resolved.epub"),
        raising=False,
    )

    metadata = await service.resolve_content_unit_progress_metadata(
        object(),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
    )

    assert metadata.canonical_source_id == "epub:stable-book-id:2"


@pytest.mark.asyncio
async def test_resolve_comic_unit_metadata_returns_page_total(monkeypatch):
    class _Provider:
        def resolve_item_reference(self, item_reference):
            return "comic.cbz" if item_reference == "comic-id" else None

        def get_units(self, filename):
            assert filename == "comic.cbz"
            return {
                "units": [
                    {
                        "source_id": "comic:comic-id:0",
                        "title": "Comic",
                        "progress_unit": "page",
                        "progress_total": 3,
                    }
                ]
            }

    monkeypatch.setattr(service, "ComicProvider", _Provider, raising=False)

    metadata = await service.resolve_content_unit_progress_metadata(
        object(),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
    )

    assert metadata.canonical_source_id == "comic:comic-id:0"
    assert metadata.progress_unit == "page"
    assert metadata.total == 3
    assert metadata.title == "Comic"


@pytest.mark.asyncio
async def test_record_content_activity_accepts_comic_source(monkeypatch):
    row = SimpleNamespace(active_seconds=30, source_id="comic:comic-id:0")
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="comic:comic-id:0",
            progress_unit="page",
            total=184,
        )

    class _CacheService:
        async def bump_version_throttled(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    activity = await service.record_content_activity(
        cast(Any, db),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
        mode="reading",
        local_date=date(2026, 4, 30),
        active_seconds_delta=30,
    )

    assert activity.source_id == "comic:comic-id:0"
    assert db.commit_calls == 1


def test_fixed_layout_progress_unit_normalizes_to_page():
    assert content_catalog_service.get_article_progress_unit("fixed_layout") == "page"


def test_page_progress_total_uses_dense_page_count_not_sentence_count():
    image_article = {
        "content_profile": "image_pages",
        "raw_images": [{"path": "a.jpg"}, {"path": "b.jpg"}],
    }
    assert (
        content_catalog_service.get_article_progress_total(
            image_article,
            sentence_count=9,
            progress_unit="page",
        )
        == 2
    )

    fixed_layout_article = {
        "content_profile": "fixed_layout",
        "progress_unit": "page",
    }
    assert (
        content_catalog_service.get_article_progress_total(
            fixed_layout_article,
            sentence_count=9,
            progress_unit="page",
        )
        == 1
    )


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_rejects_inaccessible_source(monkeypatch):
    monkeypatch.setattr(
        service,
        "source_subscription_service",
        _FakeSourceSubscriptionService(None),
        raising=False,
    )

    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            object(),
            user_id="user-1",
            source_type="epub",
            source_id="epub:missing-book:0",
        )

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_record_content_activity_uses_canonical_source_id(monkeypatch):
    db = _FakeWriteDb()

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:2",
            progress_unit="sentence",
            total=12,
        )

    class _CacheService:
        async def bump_version_throttled(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    activity = await service.record_content_activity(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
        mode="reading",
        local_date=date(2026, 4, 30),
        active_seconds_delta=30,
    )

    assert db.commit_calls == 1
    assert activity.source_id == "epub:stable-book:2"
    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "ON CONFLICT ON CONSTRAINT uq_content_activity_daily_user_source_mode_date" in sql


@pytest.mark.asyncio
async def test_save_content_progress_uses_conflict_safe_upsert(monkeypatch):
    row = SimpleNamespace(
        source_type="epub",
        source_id="epub:stable-book:2",
        anchor_kind="sentence",
        anchor_index=3,
        updated_at=None,
    )
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:2",
            progress_unit="sentence",
            total=12,
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
        anchor=ContentAnchor(kind="sentence", index=3),
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "ON CONFLICT ON CONSTRAINT uq_content_progress_user_source" in sql
    assert db.commit_calls == 1


@pytest.mark.asyncio
async def test_save_epub_content_progress_syncs_cursor_for_continue_cards(monkeypatch):
    row = SimpleNamespace(
        source_type="epub",
        source_id="epub:stable-book:2",
        anchor_kind="sentence",
        anchor_index=46,
        updated_at=None,
    )
    db = _FakeUpsertDb(row)
    cursor_calls = []

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:2",
            progress_unit="sentence",
            total=100,
            title="Chapter Two",
        )

    async def _upsert_progress_cursor(_db, **kwargs):
        cursor_calls.append(kwargs)
        return SimpleNamespace()

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "upsert_progress_cursor", _upsert_progress_cursor, raising=False)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
        anchor=ContentAnchor(kind="sentence", index=46),
    )

    assert cursor_calls == [
        {
            "user_id": "user-1",
            "source_type": "epub",
            "content_id": "epub:stable-book:2",
            "track_index": 0,
            "position_seconds": 47.0,
            "duration_seconds": 100.0,
            "is_finished": False,
            "last_mode": "reading",
            "locator": {
                "kind": "sentence",
                "source_id": "epub:stable-book:2",
                "sentence_index": 46,
                "total_sentences": 100,
            },
            "keep_max_position": True,
        }
    ]


@pytest.mark.asyncio
async def test_save_epub_content_progress_allows_backward_resume(monkeypatch):
    row = SimpleNamespace(
        source_type="epub",
        source_id="epub:stable-book:2",
        anchor_kind="sentence",
        anchor_index=7,
        updated_at=None,
    )
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:2",
            progress_unit="sentence",
            total=12,
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
        anchor=ContentAnchor(kind="sentence", index=3),
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "ON CONFLICT ON CONSTRAINT uq_content_progress_user_source" in sql
    assert "WHERE content_progress.anchor_kind !=" not in sql
    assert "content_progress.anchor_index <" not in sql


@pytest.mark.asyncio
async def test_save_comic_content_progress_allows_backward_resume(monkeypatch):
    row = SimpleNamespace(
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor_kind="page",
        anchor_index=3,
        updated_at=None,
    )
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="comic:comic-id:0",
            progress_unit="page",
            total=12,
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor=ContentAnchor(kind="page", index=3),
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "ON CONFLICT ON CONSTRAINT uq_content_progress_user_source" in sql
    assert "content_progress.anchor_index <" not in sql


@pytest.mark.asyncio
async def test_save_comic_completion_does_not_enqueue_sentence_review(monkeypatch):
    row = SimpleNamespace(
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor_kind="page",
        anchor_index=4,
        updated_at=None,
    )
    db = _FakeUpsertDb(row)
    enqueued = []

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="comic:comic-id:0",
            progress_unit="page",
            total=5,
            title="Comic",
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    async def _upsert_reading_chapter_item(**kwargs):
        enqueued.append(kwargs)
        return object(), False

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)
    monkeypatch.setattr(
        service.content_review_service,
        "upsert_reading_chapter_item",
        _upsert_reading_chapter_item,
    )

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor=ContentAnchor(kind="page", index=4),
    )

    assert enqueued == []


@pytest.mark.asyncio
async def test_save_comic_final_page_persists_completion_marker(monkeypatch):
    row = SimpleNamespace(
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor_kind="page",
        anchor_index=4,
        is_completed=True,
        completed_at=object(),
        updated_at=None,
    )
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="comic:comic-id:0",
            progress_unit="page",
            total=5,
            title="Comic",
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor=ContentAnchor(kind="page", index=4),
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "is_completed" in sql
    assert "completed_at" in sql


@pytest.mark.asyncio
async def test_save_comic_reread_keeps_existing_completion_marker(monkeypatch):
    row = SimpleNamespace(
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor_kind="page",
        anchor_index=1,
        is_completed=True,
        completed_at=object(),
        updated_at=None,
    )
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="comic:comic-id:0",
            progress_unit="page",
            total=5,
            title="Comic",
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor=ContentAnchor(kind="page", index=1),
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "content_progress.is_completed OR" in sql
    assert "coalesce(content_progress.completed_at" in sql


@pytest.mark.asyncio
async def test_save_epub_content_progress_keeps_continue_cursor_at_max(monkeypatch):
    existing = SimpleNamespace(
        source_type="epub",
        source_id="epub:stable-book:2",
        anchor_kind="sentence",
        anchor_index=7,
        updated_at=None,
    )
    db = _FakeUpsertDb(existing)
    bumped = []
    cursor_calls = []

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:2",
            progress_unit="sentence",
            total=12,
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            bumped.append(_args)
            return 1

    async def _upsert_progress_cursor(_db, **kwargs):
        cursor_calls.append(kwargs)
        return SimpleNamespace()

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "upsert_progress_cursor", _upsert_progress_cursor)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    progress = await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
        anchor=ContentAnchor(kind="sentence", index=3),
    )

    assert progress is existing
    assert db.commit_calls == 1
    assert cursor_calls[0]["content_id"] == "epub:stable-book:2"
    assert cursor_calls[0]["position_seconds"] == 8.0
    assert cursor_calls[0]["locator"]["sentence_index"] == 7
    assert bumped == [("content", "user-1")]


@pytest.mark.asyncio
async def test_record_content_activity_uses_conflict_safe_increment(monkeypatch):
    row = SimpleNamespace(active_seconds=42)
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:2",
            progress_unit="sentence",
            total=12,
        )

    class _CacheService:
        async def bump_version_throttled(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    await service.record_content_activity(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:2",
        mode="reading",
        local_date=date(2026, 4, 30),
        active_seconds_delta=30,
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "ON CONFLICT ON CONSTRAINT uq_content_activity_daily_user_source_mode_date" in sql
    assert "active_seconds = (content_activity_daily.active_seconds +" in sql
    assert db.commit_calls == 1


@pytest.mark.asyncio
async def test_save_content_progress_enqueues_review_with_readable_title(monkeypatch):
    db = _FakeWriteDb()
    enqueued = []

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:0",
            progress_unit="sentence",
            total=5,
            title="Chapter One",
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    async def _upsert_reading_chapter_item(**kwargs):
        enqueued.append(kwargs)
        return object(), False

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)
    monkeypatch.setattr(
        service.content_review_service,
        "upsert_reading_chapter_item",
        _upsert_reading_chapter_item,
    )

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:0",
        anchor=ContentAnchor(kind="sentence", index=4),
    )

    assert enqueued[0]["title"] == "Chapter One"
