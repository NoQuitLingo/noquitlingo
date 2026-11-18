import hashlib
import json

import pytest
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from sqlalchemy import func, select

from app.models.orm import (
    SourceItem,
    SourceItemUnit,
)
from app.services.content import source_item_refresh
from app.services.content.reading import reading_content_indexer
from app.services.content.reading.reading_content_indexer import index_reading_content
from app.services.content_providers.epub.artifact import current_epub_schema_identity
from tests.helpers.reading_indexer_fixtures import (
    create_book_item,
    create_reading_source,
    epub_unit_entry,
    patch_epub_indexing,
    patch_pdf_indexing,
    skip_builtin_reading_refresh,
)


@pytest.fixture(autouse=True)
def _skip_builtin_reading_refresh(monkeypatch):
    skip_builtin_reading_refresh(monkeypatch)


@pytest.mark.asyncio
async def test_index_reading_content_skips_non_convertible_local_book(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
        db_session,
        source,
        item_id="local-book",
        detail={"local_book_id": "local-book", "source_format": "txt"},
    )
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {},
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert calls == []
    assert count == 0
    assert stats["skipped"] == 1
    assert item.detail_json["index_status"] == "pending_materialization"


@pytest.mark.asyncio
async def test_index_reading_content_creates_page_unit_for_local_pdf(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
        db_session,
        source,
        item_id="pdf-item",
        detail={
            "local_book_id": "pdf-item",
            "source_format": "pdf",
            "filename": "sample.pdf",
        },
    )
    item.checksum = "sha256:" + "a" * 64
    item.size_bytes = 2048
    item.detail_json = {**item.detail_json, "source_mtime_ns": 123456789}
    epub_calls = []
    pdf_calls = []
    patch_epub_indexing(monkeypatch, epub_calls, {})
    patch_pdf_indexing(
        monkeypatch,
        pdf_calls,
        {
            "sample.pdf": [
                {
                    "source_id": "pdf:pdf-item:0",
                    "source_type": "pdf",
                    "unit_index": 0,
                    "title": "Book",
                    "preview": "12 pages",
                    "progress_unit": "page",
                    "progress_total": 12,
                    "content_profile": "fixed_layout",
                    "capabilities_json": {"supports_sentence_study": False},
                    "detail_json": {"filename": "sample.pdf", "page_count": 12},
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert epub_calls == []
    assert pdf_calls == [("pdf-item", "sample.pdf")]
    assert stats["indexed_units"] == 1
    assert unit.source_id == "pdf:pdf-item:0"
    assert unit.source_type == "pdf"
    assert unit.progress_unit == "page"
    assert unit.progress_total == 12
    assert item.detail_json["index_status"] == "indexed"
    assert item.detail_json["indexed_pdf_item_id"] == "stable-pdf-item"
    assert item.detail_json["indexed_pdf_revision"] == "sha256:" + "a" * 64
    assert item.detail_json["page_count"] == 12
    assert item.detail_json["indexed_units"] == 1
    assert unit.detail_json["document_revision"] == "sha256:" + "a" * 64
    assert unit.detail_json["source_size_bytes"] == 2048
    assert unit.detail_json["source_mtime_ns"] == 123456789

    # Recreating the pathname with identical bytes changes its stat but not the
    # revision or structural page unit. Refresh serving metadata without paying
    # for another PDFium manifest build.
    item.detail_json = {**item.detail_json, "source_mtime_ns": 987654321}
    second_stats = await index_reading_content(db_session, generation=2)
    await db_session.refresh(unit)
    await db_session.refresh(unit, attribute_names=["detail_json"])

    assert pdf_calls == [("pdf-item", "sample.pdf")]
    assert second_stats["indexed_units"] == 0
    assert second_stats["skipped"] == 1
    assert unit.detail_json["source_mtime_ns"] == 987654321
    assert unit.detail_json["source_size_bytes"] == 2048
    assert unit.indexed_generation == 2


@pytest.mark.asyncio
async def test_index_reading_content_materializes_convertible_local_book_before_indexing(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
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
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "local-cache/local-book-azw3.epub": [
                epub_unit_entry(item_id="stable-local-book-azw3")
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert materialized == ["local-book-azw3"]
    assert calls == ["local-cache/local-book-azw3.epub"]
    assert count == 1
    assert stats["indexed_units"] == 1
    assert item.detail_json["index_status"] == "indexed"


@pytest.mark.asyncio
async def test_index_reading_content_persists_convertible_local_conversion_failure(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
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
    patch_epub_indexing(monkeypatch, calls, {})

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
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
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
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
    patch_epub_indexing(monkeypatch, calls, {})

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert calls == []
    assert count == 0
    assert stats["skipped"] == 1
    assert item.detail_json["index_status"] == "failed"
    assert item.detail_json["index_error"] == "ebook-convert failed: DRMError"


@pytest.mark.asyncio
async def test_index_reading_content_retries_legacy_local_conversion_failure(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
        db_session,
        source,
        item_id="legacy-runtime-failure",
        detail={
            "local_book_id": "legacy-runtime-failure",
            "source_format": "mobi",
            "index_status": "failed",
            "index_error": "ebook-convert failed.",
        },
    )
    item.checksum = "sha256:same-source"
    item.size_bytes = 123
    legacy_payload = {
        "checksum": item.checksum,
        "filename": "local-materialization",
        "size_bytes": item.size_bytes,
        "source_format": "mobi",
        **current_epub_schema_identity(),
    }
    detail = dict(item.detail_json)
    detail["index_fingerprint"] = hashlib.sha256(
        json.dumps(legacy_payload, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()
    item.detail_json = detail
    await db_session.flush()
    materialized = []
    calls = []

    async def fake_materialize(*, db, item, commit=True):
        assert db is db_session
        assert commit is False
        materialized.append(item.item_id)
        return "local-cache/legacy-runtime-failure.epub"

    monkeypatch.setattr(
        reading_content_indexer,
        "materialize_local_book_epub",
        fake_materialize,
        raising=False,
    )
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "local-cache/legacy-runtime-failure.epub": [
                epub_unit_entry(item_id="stable-legacy-runtime-failure")
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=2)

    assert materialized == ["legacy-runtime-failure"]
    assert calls == ["local-cache/legacy-runtime-failure.epub"]
    assert stats["indexed_items"] == 1
    assert item.detail_json["index_status"] == "indexed"


@pytest.mark.asyncio
async def test_index_reading_content_retries_failed_local_conversion_after_source_changes(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
        db_session,
        source,
        item_id="local-book-drm",
        detail={
            "local_book_id": "local-book-drm",
            "source_format": "azw3",
            "index_status": "failed",
            "index_error": "ebook-convert failed: DRMError",
            "index_fingerprint": "old-fingerprint",
        },
    )
    item.checksum = "sha256:new"
    await db_session.flush()
    materialized = []
    calls = []

    async def fake_materialize(*, db, item, commit=True):
        assert db is db_session
        assert commit is False
        materialized.append(item.item_id)
        return "local-cache/local-book-drm.epub"

    monkeypatch.setattr(
        reading_content_indexer,
        "materialize_local_book_epub",
        fake_materialize,
        raising=False,
    )
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "local-cache/local-book-drm.epub": [
                epub_unit_entry(item_id="stable-local-book-drm")
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=2)

    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert materialized == ["local-book-drm"]
    assert calls == ["local-cache/local-book-drm.epub"]
    assert stats["indexed_items"] == 1
    assert item.detail_json["index_status"] == "indexed"


@pytest.mark.asyncio
async def test_index_reading_content_materializes_local_epub_before_indexing(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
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
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"local-cache/local-book.epub": [epub_unit_entry(item_id="stable-local-book")]},
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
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
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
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
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"local-cache/local-book.epub": [epub_unit_entry(item_id="stable-local-book")]},
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert calls == ["local-cache/local-book.epub"]
    assert count == 1
    assert stats["indexed_units"] == 1
    assert item.detail_json["index_status"] == "indexed"


@pytest.mark.asyncio
async def test_index_reading_content_skips_current_local_book_after_source_refresh(
    db_session, monkeypatch
):
    source = await create_reading_source(
        db_session,
        source_id="builtin:reading:local",
    )
    source.detail_json = {"provider": "builtin_local"}
    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        size_bytes=None,
        checksum="sha256:same",
        status="active",
        active_epub_artifact_key="a" * 64,
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "library_rel_path": "books/local-book.epub",
            "epub_filename": "local-cache/local-book.epub",
            "index_status": "indexed",
            "indexed_units": 1,
            "epub_word_count_model_version": (
                reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION
            ),
        },
    )
    db_session.add(item)
    await db_session.flush()
    detail = dict(item.detail_json)
    detail["index_fingerprint"] = reading_content_indexer._fingerprint(
        item,
        "local-cache/local-book.epub",
    )
    item.detail_json = detail
    await db_session.flush()

    monkeypatch.setattr(
        source_item_refresh,
        "_local_book_entries_for_builtin_library",
        lambda _existing_cover_metadata=None: [
            {
                "item_id": "local-book",
                "item_type": "book",
                "title": "Local Book",
                "resources": {"native": []},
                "mode_capabilities": {"reading": "native"},
                "size_bytes": 12,
                "checksum": "sha256:same",
                "detail_json": {
                    "local_book_id": "local-book",
                    "source_format": "epub",
                    "library_rel_path": "books/local-book.epub",
                },
            }
        ],
    )

    async def refresh_with_source_sync(db):
        changed, _ = await source_item_refresh.refresh_reading_source_items(
            db=db,
            source=source,
            existing_items={"local-book": item},
            builtin_local_provider="builtin_local",
        )
        return changed

    materialized = []

    async def fake_materialize(*, db, item, commit=True):
        materialized.append(item.item_id)
        return "local-cache/local-book.epub"

    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"local-cache/local-book.epub": [epub_unit_entry(item_id="stable-local-book")]},
    )
    monkeypatch.setattr(
        reading_content_indexer,
        "refresh_builtin_reading_source_items",
        refresh_with_source_sync,
    )
    monkeypatch.setattr(
        reading_content_indexer,
        "materialize_local_book_epub",
        fake_materialize,
        raising=False,
    )

    stats = await index_reading_content(db_session, generation=2)

    assert stats["skipped"] == 1
    assert stats["indexed_units"] == 0
    assert materialized == []
    assert calls == []
    assert item.detail_json["index_status"] == "indexed"
    assert item.detail_json["epub_filename"] == "local-cache/local-book.epub"


@pytest.mark.asyncio
async def test_index_reading_content_does_not_set_epub_word_count_version_for_pdf(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session, source_id="builtin:reading:local")
    item = await create_book_item(
        db_session,
        source,
        item_id="pdf-item",
        detail={
            "local_book_id": "pdf-item",
            "source_format": "pdf",
            "filename": "sample.pdf",
        },
    )
    item.checksum = "sha256:" + "b" * 64
    patch_pdf_indexing(
        monkeypatch,
        [],
        {
            "sample.pdf": [
                {
                    "source_id": "pdf:pdf-item:0",
                    "source_type": "pdf",
                    "unit_index": 0,
                    "title": "Book",
                    "progress_unit": "page",
                    "progress_total": 12,
                    "content_profile": "fixed_layout",
                    "capabilities_json": {},
                    "detail_json": {"filename": "sample.pdf", "page_count": 12},
                }
            ]
        },
    )

    await index_reading_content(db_session, generation=8)

    assert item.detail_json["index_status"] == "indexed"
    assert "epub_word_count_model_version" not in item.detail_json
