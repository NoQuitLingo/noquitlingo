from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects import postgresql

from app.models.content.content_schemas import (
    ContentActivityRequest,
    ContentAnchor,
    ContentProgressRequest,
    SourceType,
)
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core import content_catalog_service
from app.services.content.index import content_index_service
from app.services.content.core import content_progress_service as service
from app.services.content.core.content_progress_service import validate_anchor_for_unit
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
)
from app.services.core.source_id import build_epub_source_id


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
        raise AssertionError(
            "content progress writes must not rely on read-then-insert"
        )

    async def commit(self):
        self.commit_calls += 1


class _FakeActivityWordCountDb(_FakeUpsertDb):
    def __init__(self, row, scalar_values):
        super().__init__(row)
        self.scalar_values = list(scalar_values)

    async def scalar(self, stmt):
        self.statements.append(stmt)
        if not self.scalar_values:
            raise AssertionError("unexpected scalar query")
        return self.scalar_values.pop(0)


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


def _provider_boom(*_args, **_kwargs):
    raise AssertionError("provider parsing must not run in progress metadata path")


async def _seed_indexed_unit(
    db_session,
    *,
    content_source_id: str,
    content_source_type: str,
    item_id: str,
    item_title: str,
    unit_source_id: str,
    unit_source_type: str,
    unit_index: int,
    unit_title: str,
    progress_unit: str,
    progress_total: int,
    word_count: int = 0,
    item_detail: dict | None = None,
    instance_library_book: bool = True,
    owners: tuple[str, ...] = ("user-1",),
):
    source = ContentSource(
        source_id=content_source_id,
        source_type=content_source_type,
        title=item_title,
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    detail = dict(item_detail or {})
    if (
        instance_library_book
        and content_source_id == "builtin:reading:local"
        and content_source_type == "reading"
    ):
        detail.setdefault("local_book_id", item_id)
        detail.setdefault("source_format", unit_source_type)

    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title=item_title,
        item_type="book" if content_source_type == "reading" else "comic_book",
        status="active",
        detail_json=detail,
    )
    db_session.add(item)
    await db_session.flush()
    if unit_source_type != "plain_text":
        db_session.add_all(
            LibraryEntry(user_id=user, source_item_id=item.id) for user in owners
        )

    unit = SourceItemUnit(
        source_item_id=item.id,
        source_id=unit_source_id,
        source_type=unit_source_type,
        unit_index=unit_index,
        title=unit_title,
        progress_unit=progress_unit,
        progress_total=progress_total,
        word_count=word_count,
        status="active",
        detail_json={},
    )
    db_session.add(unit)
    await db_session.flush()
    return item, unit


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


def test_calculate_reading_word_delta_counts_new_progress_with_time_cap():
    delta = service.calculate_reading_word_delta(
        word_count=1000,
        progress_total=100,
        anchor_index=49,
        previous_counted_total=100,
        active_seconds_delta=30,
    )

    assert delta == 240


def test_calculate_reading_word_delta_ignores_regressions_and_non_sentence_units():
    assert (
        service.calculate_reading_word_delta(
            word_count=1000,
            progress_total=100,
            anchor_index=9,
            previous_counted_total=200,
            active_seconds_delta=30,
        )
        == 0
    )
    assert (
        service.calculate_reading_word_delta(
            word_count=1000,
            progress_total=0,
            anchor_index=9,
            previous_counted_total=0,
            active_seconds_delta=30,
        )
        == 0
    )


def test_validate_anchor_rejects_out_of_range_index():
    with pytest.raises(HTTPException) as exc:
        validate_anchor_for_unit(
            anchor_kind="sentence",
            anchor_index=10,
            expected_progress_unit="sentence",
            total=10,
        )
    assert exc.value.status_code == 400


def test_pdf_source_type_and_progress_request_contract():
    assert SourceType.PDF.value == "pdf"

    request = ContentProgressRequest(
        source_type="pdf",
        source_id="pdf:item:0",
        anchor=ContentAnchor(kind="page", index=0),
    )

    assert request.source_type == "pdf"
    assert request.anchor.kind == "page"


def test_pdf_activity_request_accepts_reading_mode():
    request = ContentActivityRequest(
        source_type="pdf",
        source_id="pdf:item:0",
        mode="reading",
        local_date=date(2026, 6, 21),
        active_seconds_delta=30,
    )

    assert request.source_type == "pdf"
    assert request.mode == "reading"


def test_youtube_activity_request_is_activity_only():
    request = ContentActivityRequest(
        source_type="youtube",
        source_id="youtube",
        mode="youtube",
        local_date=date(2026, 7, 25),
        active_seconds_delta=60,
    )

    assert request.source_type == "youtube"
    assert request.mode == "youtube"
    assert not hasattr(SourceType, "YOUTUBE")


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_reads_index_without_provider_scan(
    db_session, monkeypatch
):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Indexed Book",
        unit_source_id="epub:stable-book-id:2",
        unit_source_type="epub",
        unit_index=2,
        unit_title="Indexed Chapter",
        progress_unit="sentence",
        progress_total=12,
        item_detail={
            "local_book_id": "book.epub",
            "indexed_epub_book_id": "stable-book-id",
            "filename": "local-cache/book.epub",
        },
    )
    await db_session.commit()
    monkeypatch.setattr(service, "EpubProvider", _provider_boom, raising=False)

    metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="user-1",
        source_type="epub",
        source_id="epub:stable-book-id:2",
    )

    assert metadata.canonical_source_id == "epub:stable-book-id:2"
    assert metadata.progress_unit == "sentence"
    assert metadata.total == 12
    assert metadata.title == "Indexed Chapter"


@pytest.mark.asyncio
async def test_resolve_legacy_epub_id_uses_locator_alias_not_ordinal(db_session):
    old_unit = {
        "source_id": "epub:stable-book-id@u2:4",
        "source_type": "epub",
        "unit_index": 4,
        "title": "Legacy Chapter",
        "progress_unit": "sentence",
        "progress_total": 100,
        "detail_json": {
            "document_path": "Text/a.xhtml",
            "href": "Text/a.xhtml",
            "physical_sentence_start": 0,
            "physical_sentence_end": 100,
        },
    }
    new_units = [
        {
            **old_unit,
            "source_id": "epub:stable-book-id@u6:8",
            "unit_index": 8,
            "title": "First Half",
            "progress_total": 40,
            "detail_json": {
                **old_unit["detail_json"],
                "physical_sentence_end": 40,
            },
        },
        {
            **old_unit,
            "source_id": "epub:stable-book-id@u6:9",
            "unit_index": 9,
            "title": "Second Half",
            "progress_total": 60,
            "detail_json": {
                **old_unit["detail_json"],
                "physical_sentence_start": 40,
            },
        },
    ]
    aliases = build_epub_unit_alias_payload([old_unit], new_units)
    item, unit = await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Indexed Book",
        unit_source_id="epub:stable-book-id@u6:9",
        unit_source_type="epub",
        unit_index=9,
        unit_title="Second Half",
        progress_unit="sentence",
        progress_total=60,
        item_detail={
            "indexed_epub_book_id": "stable-book-id",
            "epub_unit_aliases": aliases,
        },
    )
    unit.detail_json = new_units[1]["detail_json"]
    await db_session.commit()

    metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="user-1",
        source_type="epub",
        source_id="epub:stable-book-id@u2:4",
        anchor_index=70,
    )

    assert metadata.canonical_source_id == "epub:stable-book-id@u6:9"
    assert metadata.canonical_anchor_index == 30
    assert metadata.locator_context == {
        "document_path": "Text/a.xhtml",
        "href": "Text/a.xhtml",
        "physical_sentence_start": 40,
    }


@pytest.mark.asyncio
async def test_resolve_legacy_epub_id_without_alias_rejects_same_ordinal_v6_unit(
    db_session, monkeypatch
):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Indexed Book",
        unit_source_id="epub:stable-book-id@u6:4",
        unit_source_type="epub",
        unit_index=4,
        unit_title="Different Chapter",
        progress_unit="sentence",
        progress_total=12,
        item_detail={"indexed_epub_book_id": "stable-book-id"},
    )
    await db_session.commit()

    monkeypatch.setattr(
        content_index_service.ContentIndexService, "refresh", _provider_boom
    )
    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="user-1",
            source_type="epub",
            source_id="epub:stable-book-id@u2:4",
            anchor_index=5,
        )

    assert exc.value.status_code == 404
    assert "not ready" in str(exc.value.detail).lower()


@pytest.mark.asyncio
async def test_save_legacy_epub_progress_writes_migrated_v6_anchor_and_locator(
    db_session, monkeypatch
):
    old_unit = {
        "source_id": "epub:stable-book-id@u2:4",
        "source_type": "epub",
        "unit_index": 4,
        "title": "Legacy Chapter",
        "progress_unit": "sentence",
        "progress_total": 100,
        "detail_json": {
            "document_path": "Text/a.xhtml",
            "href": "Text/a.xhtml",
            "physical_sentence_start": 0,
            "physical_sentence_end": 100,
        },
    }
    new_unit = {
        **old_unit,
        "source_id": "epub:stable-book-id@u6:9",
        "unit_index": 9,
        "title": "Second Half",
        "progress_total": 60,
        "detail_json": {
            **old_unit["detail_json"],
            "physical_sentence_start": 40,
        },
    }
    first_unit = {
        **old_unit,
        "source_id": "epub:stable-book-id@u6:8",
        "unit_index": 8,
        "title": "First Half",
        "progress_total": 40,
        "detail_json": {
            **old_unit["detail_json"],
            "physical_sentence_end": 40,
        },
    }
    aliases = build_epub_unit_alias_payload([old_unit], [first_unit, new_unit])
    _, unit = await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Indexed Book",
        unit_source_id="epub:stable-book-id@u6:9",
        unit_source_type="epub",
        unit_index=9,
        unit_title="Second Half",
        progress_unit="sentence",
        progress_total=60,
        item_detail={
            "indexed_epub_book_id": "stable-book-id",
            "epub_unit_aliases": aliases,
        },
    )
    unit.detail_json = new_unit["detail_json"]
    await db_session.commit()

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    await service.save_content_progress(
        db_session,
        user_id="user-1",
        source_type="epub",
        source_id="epub:stable-book-id@u2:4",
        anchor=ContentAnchor(kind="sentence", index=70),
    )

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert progress is not None
    assert progress.source_id == "epub:stable-book-id@u6:9"
    assert progress.anchor_index == 30
    assert cursor is not None
    assert cursor.content_id == "epub:stable-book-id@u6:9"
    assert cursor.locator["sentence_index"] == 30
    assert cursor.locator["physical_sentence_index"] == 70


@pytest.mark.asyncio
async def test_save_merged_epub_progress_uses_matching_document_span(
    db_session, monkeypatch
):
    _, unit = await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Indexed Book",
        unit_source_id="epub:stable-book-id@u6:1",
        unit_source_type="epub",
        unit_index=1,
        unit_title="What is Economics?",
        progress_unit="sentence",
        progress_total=74,
        item_detail={"indexed_epub_book_id": "stable-book-id"},
    )
    unit.detail_json = {
        "document_path": "text/part0004_split_000.html",
        "href": "text/part0004_split_000.html#chapter",
        "physical_sentence_start": 0,
        "physical_sentence_end": 74,
        "document_spans": [
            {
                "document_path": "text/part0004_split_000.html",
                "physical_start": 0,
                "physical_end": 6,
                "logical_start": 0,
                "logical_end": 6,
            },
            {
                "document_path": "text/part0004_split_004.html",
                "physical_start": 0,
                "physical_end": 37,
                "logical_start": 37,
                "logical_end": 74,
            },
        ],
    }
    await db_session.commit()

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    await service.save_content_progress(
        db_session,
        user_id="user-1",
        source_type="epub",
        source_id="epub:stable-book-id@u6:1",
        anchor=ContentAnchor(kind="sentence", index=73),
    )

    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert cursor is not None
    assert cursor.locator["document_path"] == "text/part0004_split_004.html"
    assert cursor.locator["href"] == "text/part0004_split_004.html"
    assert cursor.locator["physical_sentence_index"] == 36


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_uses_provider_for_too_large_local_reading(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="huge-book",
            title="Huge Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "huge-book",
                "source_format": "epub",
                "epub_filename": "local-cache/huge-book.epub",
                "index_status": "too_many_units",
            },
        )
    )
    await db_session.flush()

    item_id = await db_session.scalar(select(SourceItem.id))
    db_session.add(LibraryEntry(user_id="u_huge", source_item_id=item_id))
    await db_session.flush()

    async def _trigger_content_index_refresh(*_args, **_kwargs):
        raise AssertionError("too-large Reading progress must not request reindex")

    class _Provider:
        def get_book_id(self, filename):
            assert filename == "local-cache/huge-book.epub"
            return "huge-book"

        def get_articles(self, filename):
            assert filename == "local-cache/huge-book.epub"
            return [
                {
                    "title": "Huge Chapter",
                    "full_text": "One. Two. Three.",
                    "blocks": [],
                }
            ]

        def get_block_sentence_count(self, article):
            assert article["title"] == "Huge Chapter"
            return 3

    import app.services.content_providers.epub_provider as epub_provider_module

    monkeypatch.setattr(
        service.source_subscription_service,
        "local_book_record_from_metadata",
        lambda **kwargs: object(),
    )
    monkeypatch.setattr(
        service.source_subscription_service,
        "ensure_local_book_epub",
        lambda *args, **kwargs: "local-cache/huge-book.epub",
    )
    monkeypatch.setattr(
        content_index_service.ContentIndexService,
        "refresh",
        _trigger_content_index_refresh,
    )
    monkeypatch.setattr(epub_provider_module, "EpubProvider", _Provider)

    @asynccontextmanager
    async def metadata_session():
        yield db_session

    source_id = build_epub_source_id("huge-book", 0)
    prepared_epub = await service.prepare_epub_progress_metadata(
        metadata_session,
        user_id="u_huge",
        source_type="epub",
        source_id=source_id,
    )
    metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="u_huge",
        source_type="epub",
        source_id=source_id,
        prepared_epub=prepared_epub,
    )

    assert metadata.canonical_source_id == source_id
    assert metadata.progress_unit == "sentence"
    assert metadata.total == 3
    assert metadata.title == "Huge Chapter"


@pytest.mark.asyncio
async def test_resolve_comic_unit_metadata_reads_index_without_provider_scan(
    db_session, monkeypatch
):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:visual-reading:local",
        content_source_type="visual-reading",
        item_id="comic-id",
        item_title="Indexed Comic",
        unit_source_id="comic:comic-id:0",
        unit_source_type="comic",
        unit_index=0,
        unit_title="Indexed Comic",
        progress_unit="page",
        progress_total=184,
        item_detail={"page_count": 184},
    )
    await db_session.commit()
    monkeypatch.setattr(service, "ComicProvider", _provider_boom, raising=False)

    metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
    )

    assert metadata.canonical_source_id == "comic:comic-id:0"
    assert metadata.progress_unit == "page"
    assert metadata.total == 184
    assert metadata.title == "Indexed Comic"


@pytest.mark.asyncio
async def test_resolve_pdf_unit_metadata_reads_indexed_reading_unit(db_session):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="pdf-item-id",
        item_title="Indexed PDF",
        unit_source_id="pdf:pdf-item-id:0",
        unit_source_type="pdf",
        unit_index=0,
        unit_title="Indexed PDF",
        progress_unit="page",
        progress_total=120,
        item_detail={
            "local_book_id": "pdf-item-id",
            "source_format": "pdf",
            "index_status": "indexed",
        },
    )
    await db_session.commit()

    metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="user-1",
        source_type="pdf",
        source_id="pdf:pdf-item-id:0",
    )

    assert metadata.canonical_source_id == "pdf:pdf-item-id:0"
    assert metadata.progress_unit == "page"
    assert metadata.total == 120
    assert metadata.title == "Indexed PDF"


@pytest.mark.asyncio
async def test_resolve_pdf_unit_metadata_rejects_inaccessible_remote_pdf(db_session):
    await _seed_indexed_unit(
        db_session,
        content_source_id="source:remote-reading",
        content_source_type="reading",
        item_id="remote-pdf-id",
        item_title="Remote PDF",
        unit_source_id="pdf:remote-pdf-id:0",
        unit_source_type="pdf",
        unit_index=0,
        unit_title="Remote PDF",
        progress_unit="page",
        progress_total=24,
        item_detail={"source_format": "pdf", "index_status": "indexed"},
    )
    await db_session.commit()

    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="user-without-download",
            source_type="pdf",
            source_id="pdf:remote-pdf-id:0",
        )

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_save_pdf_content_progress_rejects_sentence_anchor(monkeypatch):
    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="pdf:pdf-item-id:0",
            progress_unit="page",
            total=120,
        )

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)

    with pytest.raises(HTTPException) as exc:
        await service.save_content_progress(
            cast(Any, _FakeWriteDb()),
            user_id="user-1",
            source_type="pdf",
            source_id="pdf:pdf-item-id:0",
            anchor=ContentAnchor(kind="sentence", index=0),
        )

    assert exc.value.status_code == 400
    assert "anchor" in str(exc.value.detail).lower()


@pytest.mark.asyncio
async def test_record_pdf_activity_rejects_sentence_study_mode(monkeypatch):
    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="pdf:pdf-item-id:0",
            progress_unit="page",
            total=120,
        )

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)

    with pytest.raises(HTTPException) as exc:
        await service.record_content_activity(
            cast(Any, _FakeWriteDb()),
            user_id="user-1",
            source_type="pdf",
            source_id="pdf:pdf-item-id:0",
            mode="sentence_study",
            local_date=date(2026, 6, 21),
            active_seconds_delta=30,
        )

    assert exc.value.status_code == 400
    assert "sentence" in str(exc.value.detail).lower()


@pytest.mark.asyncio
async def test_save_pdf_final_page_marks_completed_without_review_enqueue(monkeypatch):
    row = SimpleNamespace(
        source_type="pdf",
        source_id="pdf:pdf-item-id:0",
        anchor_kind="page",
        anchor_index=119,
        is_completed=True,
        completed_at=object(),
        updated_at=None,
    )
    db = _FakeUpsertDb(row)

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="pdf:pdf-item-id:0",
            progress_unit="page",
            total=120,
            title="Indexed PDF",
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
        source_type="pdf",
        source_id="pdf:pdf-item-id:0",
        anchor=ContentAnchor(kind="page", index=119),
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "is_completed" in sql
    assert "completed_at" in sql


@pytest.mark.asyncio
async def test_save_pdf_progress_resets_revision_specific_state(
    db_session, monkeypatch
):
    previous_revision = "sha256:" + "a" * 64
    current_revision = "sha256:" + "b" * 64
    db_session.add(
        ContentProgress(
            user_id="user-1",
            source_type="pdf",
            source_id="pdf:pdf-item-id:0",
            document_revision=previous_revision,
            anchor_kind="page",
            anchor_index=19,
            word_counted_anchor_index=19,
            word_counted_total=250,
            is_completed=True,
            completed_at=datetime(2026, 8, 28, tzinfo=UTC),
        )
    )
    await db_session.commit()

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="pdf:pdf-item-id:0",
            progress_unit="page",
            total=20,
            title="Indexed PDF",
        )

    class _CacheService:
        async def bump_version(self, *_args, **_kwargs):
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)

    await service.save_content_progress(
        db_session,
        user_id="user-1",
        source_type="pdf",
        source_id="pdf:pdf-item-id:0",
        document_revision=current_revision,
        anchor=ContentAnchor(kind="page", index=2),
    )
    progress = await service.get_content_progress(
        db_session,
        user_id="user-1",
        source_type="pdf",
        source_id="pdf:pdf-item-id:0",
        document_revision=current_revision,
    )

    assert progress is not None
    assert progress.document_revision == current_revision
    assert progress.anchor_index == 2
    assert progress.word_counted_anchor_index is None
    assert progress.word_counted_total == 0
    assert progress.is_completed is False
    assert progress.completed_at is None

    await service.save_content_progress(
        db_session,
        user_id="user-1",
        source_type="pdf",
        source_id="pdf:pdf-item-id:0",
        document_revision=current_revision,
        anchor=ContentAnchor(kind="page", index=19),
    )
    await service.save_content_progress(
        db_session,
        user_id="user-1",
        source_type="pdf",
        source_id="pdf:pdf-item-id:0",
        document_revision=current_revision,
        anchor=ContentAnchor(kind="page", index=1),
    )
    await db_session.refresh(progress)
    assert progress.anchor_index == 1
    assert progress.is_completed is True
    assert progress.completed_at is not None


@pytest.mark.asyncio
async def test_resolve_epub_missing_index_unit_returns_index_not_ready(
    db_session, monkeypatch
):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Indexed Book",
        unit_source_id="epub:stable-book-id:0",
        unit_source_type="epub",
        unit_index=0,
        unit_title="Opening",
        progress_unit="sentence",
        progress_total=8,
        item_detail={"indexed_epub_book_id": "stable-book-id"},
    )
    await db_session.commit()
    monkeypatch.setattr(service, "EpubProvider", _provider_boom, raising=False)
    scheduled_scopes = []

    async def _fake_trigger(*args, **kwargs):
        scheduled_scopes.append((args, kwargs))

    monkeypatch.setattr(
        content_index_service.ContentIndexService, "refresh", _fake_trigger
    )

    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="user-1",
            source_type="epub",
            source_id="epub:stable-book-id:5",
        )

    assert exc.value.status_code == 404
    assert "index" in str(exc.value.detail).lower()
    assert scheduled_scopes == []


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_returns_progress_unit_and_total(db_session):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Book",
        unit_source_id="epub:book.epub:0",
        unit_source_type="epub",
        unit_index=0,
        unit_title="Chapter 1",
        progress_unit="sentence",
        progress_total=12,
    )
    await db_session.commit()

    metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="user-1",
        source_type="epub",
        source_id="epub:book.epub:0",
    )

    assert metadata.progress_unit == "sentence"
    assert metadata.total == 12


@pytest.mark.asyncio
async def test_resolve_epub_unit_metadata_rejects_unverifiable_local_cache(
    db_session,
    monkeypatch,
):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="legacy-book",
        item_title="Legacy Book",
        unit_source_id="epub:legacy-book:0",
        unit_source_type="epub",
        unit_index=0,
        unit_title="Chapter 1",
        progress_unit="sentence",
        progress_total=10,
        item_detail={"epub_filename": "local-cache/legacy-book.epub"},
        instance_library_book=False,
    )
    await db_session.commit()
    monkeypatch.setattr(service, "EpubProvider", _provider_boom, raising=False)

    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="user-1",
            source_type="epub",
            source_id="epub:legacy-book:0",
        )

    assert exc.value.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("has_alias", [False, True])
async def test_nonexact_epub_identity_requires_persisted_mapping_not_same_ordinal(
    db_session, has_alias
):
    requested_id = build_epub_source_id("filename-alias", 2)
    canonical_id = build_epub_source_id("stable-book-id", 2)
    item, unit = await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="filename-alias",
        item_title="Book",
        unit_source_id=canonical_id,
        unit_source_type="epub",
        unit_index=2,
        unit_title="Chapter 3",
        progress_unit="sentence",
        progress_total=8,
    )
    if has_alias:
        old_unit = {
            "source_id": requested_id,
            "source_type": "epub",
            "unit_index": 2,
            "title": "Chapter 3",
            "progress_unit": "sentence",
            "progress_total": 8,
            "detail_json": {
                "document_path": "Text/chapter.xhtml",
                "physical_sentence_start": 0,
                "physical_sentence_end": 8,
            },
        }
        new_unit = {**old_unit, "source_id": canonical_id}
        item.detail_json = {
            **item.detail_json,
            "epub_unit_aliases": build_epub_unit_alias_payload([old_unit], [new_unit]),
        }
        unit.detail_json = new_unit["detail_json"]
    retained = ContentProgress(
        user_id="user-1",
        source_type="epub",
        source_id=requested_id,
        anchor_kind="sentence",
        anchor_index=3,
    )
    db_session.add(retained)
    await db_session.commit()

    async def resolve():
        return await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="user-1",
            source_type="epub",
            source_id=requested_id,
            anchor_index=3,
            indexed_only=True,
        )

    if has_alias:
        metadata = await resolve()
        assert metadata.canonical_source_id == canonical_id
        assert metadata.canonical_anchor_index == 3
    else:
        with pytest.raises(HTTPException) as error:
            await resolve()
        assert error.value.status_code == 404
    await db_session.refresh(retained)
    assert retained.source_id == requested_id
    assert retained.anchor_index == 3


@pytest.mark.asyncio
async def test_resolve_comic_unit_metadata_returns_page_total(db_session):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:visual-reading:local",
        content_source_type="visual-reading",
        item_id="comic-id",
        item_title="Comic",
        unit_source_id="comic:comic-id:0",
        unit_source_type="comic",
        unit_index=0,
        unit_title="Comic",
        progress_unit="page",
        progress_total=3,
    )
    await db_session.commit()

    metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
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
async def test_resolve_epub_unit_metadata_rejects_inaccessible_source(db_session):
    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="user-1",
            source_type="epub",
            source_id="epub:missing-book:0",
        )

    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_record_content_activity_preserves_requested_id_and_uses_canonical_progress(
    monkeypatch,
):
    requested_source_id = "epub:0123456789abcdef@u2:4"
    canonical_source_id = "epub:0123456789abcdef@u6:9"
    row = SimpleNamespace(
        active_seconds=30,
        source_id=requested_source_id,
        word_counted_total=0,
        word_counted_anchor_index=None,
    )
    db = _FakeActivityWordCountDb(row, scalar_values=[600])

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id=canonical_source_id,
            progress_unit="sentence",
            total=60,
            canonical_anchor_index=30,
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
        source_id=requested_source_id,
        mode="reading",
        local_date=date(2026, 4, 30),
        active_seconds_delta=30,
        anchor=ContentAnchor(kind="sentence", index=70),
    )

    assert db.commit_calls == 1
    assert activity.source_id == requested_source_id
    compiled = [(stmt, _compiled_postgres_sql(stmt)) for stmt in db.statements]
    activity_stmt = next(
        stmt for stmt, sql in compiled if "INSERT INTO content_activity_daily" in sql
    )
    progress_stmt = next(
        stmt for stmt, sql in compiled if "INSERT INTO content_progress" in sql
    )
    activity_params = activity_stmt.compile(dialect=postgresql.dialect()).params
    progress_params = progress_stmt.compile(dialect=postgresql.dialect()).params
    assert activity_params["source_id"] == requested_source_id
    assert progress_params["source_id"] == canonical_source_id
    assert progress_params["anchor_index"] == 30
    sql = "\n".join(sql for _, sql in compiled)
    assert (
        "ON CONFLICT ON CONSTRAINT uq_content_activity_daily_user_source_mode_date"
        in sql
    )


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
    monkeypatch.setattr(
        service, "upsert_progress_cursor", _upsert_progress_cursor, raising=False
    )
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
            "keep_max_position": False,
            "preserve_finished": True,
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
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="comic",
        source_id="comic:comic-id:0",
        anchor=ContentAnchor(kind="page", index=4),
    )

    assert db.commit_calls == 1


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
async def test_save_epub_content_progress_keeps_continue_cursor_at_current_position(
    monkeypatch,
):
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
    assert cursor_calls[0]["keep_max_position"] is False
    assert bumped == [("content", "user-1")]


@pytest.mark.asyncio
async def test_record_youtube_activity_skips_content_metadata(monkeypatch):
    row = SimpleNamespace(
        source_type="youtube",
        source_id="youtube",
        mode="youtube",
        active_seconds=60,
        word_count_delta=0,
    )
    db = _FakeUpsertDb(row)
    bumped = []

    async def _resolve(*_args, **_kwargs):
        raise AssertionError("YouTube activity must not resolve content metadata")

    class _CacheService:
        async def bump_version_throttled(self, *args, **kwargs):
            bumped.append((args, kwargs))
            return 1

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)

    activity = await service.record_content_activity(
        cast(Any, db),
        user_id="user-1",
        source_type="youtube",
        source_id="youtube",
        mode="youtube",
        local_date=date(2026, 7, 25),
        active_seconds_delta=60,
    )

    assert activity is row
    assert row.word_count_delta == 0
    assert len(db.statements) == 1
    assert db.commit_calls == 1
    assert bumped == [(("stats", "user-1", 30), {})]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("source_type", "source_id", "mode", "anchor"),
    [
        ("youtube", "youtube", "reading", None),
        ("epub", "epub:book:0", "youtube", None),
        ("youtube", "video-id", "youtube", None),
        ("youtube", "youtube", "youtube", ContentAnchor(kind="sentence", index=0)),
    ],
)
async def test_record_youtube_activity_rejects_invalid_identity_matrix(
    source_type, source_id, mode, anchor
):
    with pytest.raises(HTTPException) as exc:
        await service.record_content_activity(
            cast(Any, _FakeWriteDb()),
            user_id="user-1",
            source_type=source_type,
            source_id=source_id,
            mode=mode,
            local_date=date(2026, 7, 25),
            active_seconds_delta=60,
            anchor=anchor,
        )

    assert exc.value.status_code == 400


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
    assert (
        "ON CONFLICT ON CONSTRAINT uq_content_activity_daily_user_source_mode_date"
        in sql
    )
    assert "active_seconds = (content_activity_daily.active_seconds +" in sql
    assert db.commit_calls == 1


@pytest.mark.asyncio
async def test_record_content_activity_counts_reading_words(monkeypatch):
    row = SimpleNamespace(active_seconds=30, word_count_delta=240)
    db = _FakeActivityWordCountDb(row, scalar_values=[1000, 100])

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:stable-book:2",
            progress_unit="sentence",
            total=100,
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
        anchor=ContentAnchor(kind="sentence", index=49),
    )

    sql = "\n".join(_compiled_postgres_sql(stmt) for stmt in db.statements)
    assert "word_count_delta = (content_activity_daily.word_count_delta +" in sql
    assert "word_counted_anchor_index" in sql
    assert "word_counted_total" in sql
    assert db.commit_calls == 1


@pytest.mark.asyncio
async def test_record_content_activity_does_not_recount_same_anchor(db_session):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="book.epub",
        item_title="Book",
        unit_source_id="epub:stable-book:0",
        unit_source_type="epub",
        unit_index=0,
        unit_title="Chapter 1",
        progress_unit="sentence",
        progress_total=100,
        word_count=1000,
        item_detail={"indexed_epub_book_id": "stable-book"},
    )
    await db_session.commit()

    for _ in range(2):
        await service.record_content_activity(
            db_session,
            user_id="user-1",
            source_type="epub",
            source_id="epub:stable-book:0",
            mode="reading",
            local_date=date(2026, 4, 30),
            active_seconds_delta=30,
            anchor=ContentAnchor(kind="sentence", index=49),
        )

    activity = await db_session.scalar(
        select(service.ContentActivityDaily).where(
            service.ContentActivityDaily.user_id == "user-1",
            service.ContentActivityDaily.source_id == "epub:stable-book:0",
        )
    )
    progress = await service.get_content_progress(
        db_session,
        user_id="user-1",
        source_type="epub",
        source_id="epub:stable-book:0",
    )

    assert activity is not None
    assert activity.active_seconds == 60
    assert activity.word_count_delta == 240
    assert progress is not None
    assert progress.word_counted_anchor_index == 49


@pytest.mark.asyncio
async def test_save_content_progress_does_not_enroll_reading_review(monkeypatch):
    db = _FakeWriteDb()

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

    monkeypatch.setattr(service, "resolve_content_unit_progress_metadata", _resolve)
    monkeypatch.setattr(service, "cache_service", _CacheService(), raising=False)
    monkeypatch.setattr(service, "upsert_progress_cursor", _noop_progress_cursor)

    await service.save_content_progress(
        cast(Any, db),
        user_id="user-1",
        source_type="epub",
        source_id="epub:filename-alias:0",
        anchor=ContentAnchor(kind="sentence", index=4),
    )

    assert db.commit_calls == 1
    assert not hasattr(service, "content_review_service")


@pytest.mark.asyncio
async def test_save_page_based_epub_completion_does_not_enqueue_article_review(
    monkeypatch,
):
    db = _FakeWriteDb()

    async def _resolve(_db, **_kwargs):
        return service.ContentUnitProgressMetadata(
            canonical_source_id="epub:image-book:0",
            progress_unit="page",
            total=1,
            title="html/page-001.html",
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
        source_id="epub:image-book:0",
        anchor=ContentAnchor(kind="page", index=0),
    )

    assert db.commit_calls == 1


@pytest.mark.asyncio
async def test_separate_library_entries_share_metadata_not_progress(
    db_session,
):
    item, _unit = await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="shared-book.epub",
        item_title="Shared Book",
        unit_source_id="epub:shared-book:0",
        unit_source_type="epub",
        unit_index=0,
        unit_title="Chapter One",
        progress_unit="sentence",
        progress_total=20,
        item_detail={
            "indexed_epub_book_id": "shared-book",
            "owner_user_id": "owner-user",
        },
        owners=("owner-user",),
    )
    await db_session.flush()

    owner_metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="owner-user",
        source_type="epub",
        source_id="epub:shared-book:0",
    )
    with pytest.raises(HTTPException) as denied:
        await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="other-user",
            source_type="epub",
            source_id="epub:shared-book:0",
        )
    assert denied.value.status_code == 404
    db_session.add(LibraryEntry(user_id="other-user", source_item_id=item.id))
    await db_session.flush()
    other_metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="other-user",
        source_type="epub",
        source_id="epub:shared-book:0",
    )
    db_session.add_all(
        [
            ContentProgress(
                user_id="owner-user",
                source_type="epub",
                source_id="epub:shared-book:0",
                anchor_kind="sentence",
                anchor_index=3,
            ),
            ContentProgress(
                user_id="other-user",
                source_type="epub",
                source_id="epub:shared-book:0",
                anchor_kind="sentence",
                anchor_index=9,
            ),
        ]
    )
    await db_session.flush()
    owner_progress = await db_session.scalar(
        select(ContentProgress).where(
            ContentProgress.user_id == "owner-user",
            ContentProgress.source_id == "epub:shared-book:0",
        )
    )
    other_progress = await db_session.scalar(
        select(ContentProgress).where(
            ContentProgress.user_id == "other-user",
            ContentProgress.source_id == "epub:shared-book:0",
        )
    )

    assert item.detail_json["owner_user_id"] == "owner-user"
    assert owner_metadata == other_metadata
    assert owner_progress.anchor_index == 3
    assert other_progress.anchor_index == 9


@pytest.mark.asyncio
async def test_plain_text_progress_metadata_remains_owner_private(db_session):
    await _seed_indexed_unit(
        db_session,
        content_source_id="builtin:reading:local",
        content_source_type="reading",
        item_id="private-notes",
        item_title="Private Notes",
        unit_source_id="plain_text:private-notes:0",
        unit_source_type="plain_text",
        unit_index=0,
        unit_title="Private Notes",
        progress_unit="sentence",
        progress_total=2,
        item_detail={
            "owner_user_id": "owner-user",
            "source_format": "plain_text",
        },
        instance_library_book=False,
    )
    await db_session.flush()

    owner_metadata = await service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="owner-user",
        source_type="plain_text",
        source_id="plain_text:private-notes:0",
    )
    assert owner_metadata.title == "Private Notes"
    with pytest.raises(HTTPException) as exc:
        await service.resolve_content_unit_progress_metadata(
            db_session,
            user_id="other-user",
            source_type="plain_text",
            source_id="plain_text:private-notes:0",
        )
    assert exc.value.status_code == 404
