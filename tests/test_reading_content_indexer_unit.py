import pytest
from sqlalchemy import func, select

from app.models.orm import ContentSource, DownloadRecord, SourceItem, SourceItemUnit
from app.services.content.reading import reading_content_indexer
from app.services.content.reading.reading_content_indexer import index_reading_content


@pytest.fixture(autouse=True)
def _skip_builtin_reading_refresh(monkeypatch):
    async def fake_refresh(_db):
        return 0

    monkeypatch.setattr(
        reading_content_indexer,
        "refresh_builtin_reading_source_items",
        fake_refresh,
    )


async def _reading_source(db_session, *, source_id="remote:reading") -> ContentSource:
    source = ContentSource(
        source_id=source_id,
        source_type="reading",
        title="Reading",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    return source


async def _book_item(
    db_session, source: ContentSource, *, item_id="book.epub", detail=None
):
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Book",
        item_type="book",
        status="active",
        detail_json=detail or {"filename": item_id},
    )
    db_session.add(item)
    await db_session.flush()
    return item


def _patch_epub_indexing(monkeypatch, calls, entries_by_filename):
    class FakeProvider:
        def get_book_id(self, filename):
            return f"stable-{filename}"

    def fake_builder(_provider, filename):
        calls.append(filename)
        return entries_by_filename[filename]

    monkeypatch.setattr(reading_content_indexer, "EpubProvider", FakeProvider)
    monkeypatch.setattr(
        reading_content_indexer,
        "build_epub_unit_index_entries",
        fake_builder,
    )


@pytest.mark.asyncio
async def test_index_reading_content_creates_units_for_completed_remote_download(
    db_session, monkeypatch
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    calls = []
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "remote-book.epub": [
                {
                    "source_id": "epub:stable-book:0",
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter 1",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                    "content_profile": "prose",
                    "capabilities_json": {"supports_sentence_study": True},
                    "detail_json": {"filename": "remote-book.epub"},
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    unit = await db_session.scalar(select(SourceItemUnit))
    await db_session.refresh(item)
    assert calls == ["remote-book.epub"]
    assert stats["indexed_units"] == 1
    assert unit is not None
    assert unit.source_item_id == item.id
    assert unit.source_id == "epub:stable-book:0"
    assert item.detail_json["index_status"] == "indexed"
    assert item.detail_json["indexed_epub_book_id"] == "stable-remote-book.epub"
    assert item.detail_json["epub_unit_model_version"] == 2


@pytest.mark.asyncio
async def test_index_reading_content_persists_epub_parse_report_on_source_item(
    db_session, monkeypatch
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    parse_report = {
        "quality_status": "degraded",
        "strategy": "spine_fallback",
        "warnings": ["collapsed_units"],
        "metrics": {"unit_count": 1},
    }
    calls = []
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "remote-book.epub": [
                {
                    "source_id": "epub:stable-book@u2:0",
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter 1",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                    "content_profile": "mixed",
                    "capabilities_json": {"supports_sentence_study": False},
                    "detail_json": {
                        "filename": "remote-book.epub",
                        "epub_parse_quality_status": "degraded",
                        "epub_parse_report": parse_report,
                    },
                }
            ]
        },
    )

    await index_reading_content(db_session, generation=1)

    await db_session.refresh(item)
    assert item.detail_json["epub_parse_quality_status"] == "degraded"
    assert item.detail_json["epub_parse_report"] == parse_report


def test_reading_index_fingerprint_includes_epub_unit_model_version(monkeypatch):
    item = SourceItem(
        item_id="book.epub",
        title="Book",
        item_type="book",
        status="active",
        checksum="checksum",
        size_bytes=123,
        detail_json={"source_format": "epub"},
    )

    first = reading_content_indexer._fingerprint(item, "book.epub")
    monkeypatch.setattr(reading_content_indexer, "EPUB_UNIT_MODEL_VERSION", 3)
    second = reading_content_indexer._fingerprint(item, "book.epub")

    assert first != second


@pytest.mark.asyncio
async def test_index_reading_content_skips_remote_item_without_completed_download(
    db_session, monkeypatch
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    calls = []
    _patch_epub_indexing(monkeypatch, calls, {})

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert calls == []
    assert count == 0
    assert stats["skipped"] == 1
    assert item.detail_json["index_status"] == "not_downloaded"


@pytest.mark.asyncio
async def test_index_reading_content_skips_non_convertible_local_book(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="local-book",
        detail={"local_book_id": "local-book", "source_format": "pdf"},
    )
    calls = []
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {},
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert calls == []
    assert count == 0
    assert stats["skipped"] == 1
    assert item.detail_json["index_status"] == "pending_materialization"


@pytest.mark.asyncio
async def test_index_reading_content_materializes_convertible_local_book_before_indexing(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="local-book-azw3",
        detail={"local_book_id": "local-book-azw3", "source_format": "azw3"},
    )
    calls = []
    materialized = []

    async def fake_materialize(*, db, item, commit=True):
        assert db is db_session
        assert commit is False
        materialized.append(item.item_id)
        return "local-cache/local-book-azw3.epub"

    monkeypatch.setattr(
        reading_content_indexer,
        "materialize_local_book_epub",
        fake_materialize,
        raising=False,
    )
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "local-cache/local-book-azw3.epub": [
                {
                    "source_id": "epub:stable-local-book-azw3:0",
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter 1",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert materialized == ["local-book-azw3"]
    assert calls == ["local-cache/local-book-azw3.epub"]
    assert count == 1
    assert stats["indexed_units"] == 1
    assert item.detail_json["index_status"] == "indexed"


@pytest.mark.asyncio
async def test_index_reading_content_persists_convertible_local_conversion_failure(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="local-book-drm",
        detail={"local_book_id": "local-book-drm", "source_format": "azw3"},
    )
    materialized = []
    calls = []

    async def fake_materialize(*, db, item, commit=True):
        assert db is db_session
        assert commit is False
        materialized.append(item.item_id)
        raise ValueError("ebook-convert failed: DRMError")

    monkeypatch.setattr(
        reading_content_indexer,
        "materialize_local_book_epub",
        fake_materialize,
        raising=False,
    )
    _patch_epub_indexing(monkeypatch, calls, {})

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert materialized == ["local-book-drm"]
    assert calls == []
    assert count == 0
    assert stats["failed"] == 1
    assert item.detail_json["index_status"] == "failed"
    assert item.detail_json["index_error"] == "ebook-convert failed: DRMError"


@pytest.mark.asyncio
async def test_index_reading_content_preserves_failed_local_conversion_status(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="local-book-drm",
        detail={
            "local_book_id": "local-book-drm",
            "source_format": "azw3",
            "index_status": "failed",
            "index_error": "ebook-convert failed: DRMError",
        },
    )
    calls = []
    _patch_epub_indexing(monkeypatch, calls, {})

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert calls == []
    assert count == 0
    assert stats["skipped"] == 1
    assert item.detail_json["index_status"] == "failed"
    assert item.detail_json["index_error"] == "ebook-convert failed: DRMError"


@pytest.mark.asyncio
async def test_index_reading_content_materializes_local_epub_before_indexing(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="local-book",
        detail={"local_book_id": "local-book", "source_format": "epub"},
    )
    calls = []
    materialized = []

    async def fake_materialize(*, db, item, commit=True):
        assert db is db_session
        assert commit is False
        materialized.append(item.item_id)
        return "local-cache/local-book.epub"

    monkeypatch.setattr(
        reading_content_indexer,
        "materialize_local_book_epub",
        fake_materialize,
        raising=False,
    )
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "local-cache/local-book.epub": [
                {
                    "source_id": "epub:stable-local-book:0",
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter 1",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert materialized == ["local-book"]
    assert calls == ["local-cache/local-book.epub"]
    assert count == 1
    assert stats["indexed_units"] == 1
    assert item.detail_json["epub_filename"] == "local-cache/local-book.epub"
    assert item.detail_json["index_status"] == "indexed"


@pytest.mark.asyncio
async def test_index_reading_content_indexes_materialized_local_book(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="local-book",
        detail={
            "local_book_id": "local-book",
            "source_format": "mobi",
            "epub_filename": "local-cache/local-book.epub",
        },
    )
    calls = []
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "local-cache/local-book.epub": [
                {
                    "source_id": "epub:stable-local-book:0",
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter 1",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert calls == ["local-cache/local-book.epub"]
    assert count == 1
    assert stats["indexed_units"] == 1
    assert item.detail_json["index_status"] == "indexed"


@pytest.mark.asyncio
async def test_index_reading_content_rerun_updates_units_without_duplicates(
    db_session, monkeypatch
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    calls = []
    entries_by_filename = {
        "remote-book.epub": [
            {
                "source_id": "epub:stable-book:0",
                "source_type": "epub",
                "unit_index": 0,
                "title": "Chapter 1",
                "progress_unit": "sentence",
                "progress_total": 10,
            }
        ]
    }
    _patch_epub_indexing(monkeypatch, calls, entries_by_filename)

    await index_reading_content(db_session, generation=1)
    entries_by_filename["remote-book.epub"] = [
        {
            "source_id": "epub:stable-book:0",
            "source_type": "epub",
            "unit_index": 0,
            "title": "Chapter One",
            "progress_unit": "sentence",
            "progress_total": 12,
        }
    ]
    await index_reading_content(db_session, generation=2)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    unit = await db_session.scalar(select(SourceItemUnit))
    assert count == 1
    assert unit.title == "Chapter One"
    assert unit.progress_total == 12
    assert unit.indexed_generation == 2
