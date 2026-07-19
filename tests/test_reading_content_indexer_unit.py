import pytest
import logging
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
from app.models.orm import (
    ContentIndexState,
    ContentProgress,
    ContentProgressCursor,
    ContentReviewItem,
    ContentSource,
    DownloadRecord,
    ReviewItem,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.reading import reading_content_indexer
from app.services.content.reading.reading_content_indexer import index_reading_content
from app.services.content import source_item_refresh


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


def _patch_pdf_indexing(monkeypatch, calls, entries_by_filename):
    def fake_builder(item, filename):
        calls.append((item.item_id, filename))
        return f"stable-{item.item_id}", entries_by_filename[filename]

    monkeypatch.setattr(
        reading_content_indexer,
        "_build_pdf_unit_index_entries",
        fake_builder,
        raising=False,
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
    assert item.detail_json["epub_unit_model_version"] == 5
    assert item.detail_json["epub_index_schema_version"] == 2


@pytest.mark.asyncio
async def test_index_reading_content_migrates_legacy_epub_progress_by_locator(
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
    db_session.add(ContentIndexState(scope="reading", generation=1, status="running"))
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-remote-book.epub@u2:4",
            source_type="epub",
            unit_index=4,
            title="Legacy Chapter",
            progress_unit="sentence",
            progress_total=100,
            detail_json={
                "document_path": "Text/a.xhtml",
                "href": "Text/a.xhtml",
                "physical_sentence_start": 0,
                "physical_sentence_end": 100,
            },
            status="active",
            indexed_generation=0,
        )
    )
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id="epub:stable-remote-book.epub@u2:4",
            anchor_kind="sentence",
            anchor_index=70,
            word_counted_total=0,
            is_completed=False,
        )
    )
    db_session.add(
        ContentProgressCursor(
            user_id="u1",
            source_type="epub",
            content_id="epub:stable-remote-book.epub@u2:4",
            track_index=0,
            position_seconds=71,
            duration_seconds=100,
            is_finished=False,
            locator={"kind": "sentence", "sentence_index": 70},
        )
    )
    now = utc_now()
    db_session.add(
        ReviewItem(
            user_id="u1",
            source_id="epub:stable-remote-book.epub@u2:4",
            sentence_index=70,
            sentence_text="Target sentence.",
            next_review_at=now,
        )
    )
    db_session.add(
        ContentReviewItem(
            user_id="u1",
            review_type="reading_chapter",
            source_type="epub",
            content_scope_id="epub:stable-remote-book.epub@u2:4",
            title="Legacy Chapter",
            status="active",
            current_stage=0,
            next_due_at=now,
            metadata_json={},
        )
    )
    await db_session.flush()
    calls = []
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "remote-book.epub": [
                {
                    "source_id": "epub:stable-remote-book.epub@u5:8",
                    "source_type": "epub",
                    "unit_index": 8,
                    "title": "First Half",
                    "progress_unit": "sentence",
                    "progress_total": 40,
                    "detail_json": {
                        "document_path": "Text/a.xhtml",
                        "href": "Text/a.xhtml",
                        "physical_sentence_start": 0,
                        "physical_sentence_end": 40,
                    },
                },
                {
                    "source_id": "epub:stable-remote-book.epub@u5:9",
                    "source_type": "epub",
                    "unit_index": 9,
                    "title": "Second Half",
                    "progress_unit": "sentence",
                    "progress_total": 60,
                    "detail_json": {
                        "document_path": "Text/a.xhtml",
                        "href": "Text/a.xhtml",
                        "physical_sentence_start": 40,
                        "physical_sentence_end": 100,
                    },
                },
            ]
        },
    )

    await index_reading_content(db_session, generation=1)

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    review_item = await db_session.scalar(select(ReviewItem))
    content_review_item = await db_session.scalar(select(ContentReviewItem))
    legacy_unit = await db_session.scalar(
        select(SourceItemUnit).where(SourceItemUnit.unit_index == 4)
    )
    aliases = item.detail_json["epub_unit_aliases"]
    assert progress is not None
    assert progress.source_id == "epub:stable-remote-book.epub@u5:9"
    assert progress.anchor_index == 30
    assert cursor is not None
    assert cursor.content_id == "epub:stable-remote-book.epub@u5:9"
    assert cursor.locator["physical_sentence_index"] == 70
    assert review_item is not None
    assert review_item.source_id == "epub:stable-remote-book.epub@u5:9"
    assert review_item.sentence_index == 30
    assert content_review_item is not None
    assert content_review_item.content_scope_id == "epub:stable-remote-book.epub@u5:9"
    assert legacy_unit is not None
    assert legacy_unit.status == "inactive"
    assert aliases["target_unit_model_version"] == 5
    assert (
        aliases["aliases"]["epub:stable-remote-book.epub@u2:4"]["default_source_id"]
        == "epub:stable-remote-book.epub@u5:9"
    )
    assert item.detail_json["epub_unit_reference_migration"] == {
        "migrated_progress": 1,
        "merged_progress": 0,
        "unmapped_progress": 0,
        "migrated_cursors": 1,
        "merged_cursors": 0,
        "unmapped_cursors": 0,
        "migrated_review_items": 1,
        "conflicted_review_items": 0,
        "unmapped_review_items": 0,
        "migrated_content_review_items": 1,
        "conflicted_content_review_items": 0,
        "unmapped_content_review_items": 0,
    }


@pytest.mark.asyncio
async def test_index_reading_content_aborts_when_review_migration_conflicts(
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
    db_session.add(ContentIndexState(scope="reading", generation=1, status="running"))
    old_source_id = "epub:stable-remote-book.epub@u3:2"
    current_source_id = "epub:stable-remote-book.epub@u5:9"
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=old_source_id,
            source_type="epub",
            unit_index=2,
            title="Legacy Chapter",
            progress_unit="sentence",
            progress_total=20,
            detail_json={
                "document_path": "Text/a.xhtml",
                "href": "Text/a.xhtml",
                "physical_sentence_start": 0,
                "physical_sentence_end": 20,
            },
            status="active",
            indexed_generation=0,
        )
    )
    now = utc_now()
    db_session.add_all(
        [
            ReviewItem(
                user_id="u1",
                source_id=source_id,
                sentence_index=5,
                sentence_text="Target sentence.",
                next_review_at=now,
            )
            for source_id in (old_source_id, current_source_id)
        ]
    )
    await db_session.flush()
    _patch_epub_indexing(
        monkeypatch,
        [],
        {
            "remote-book.epub": [
                {
                    "source_id": current_source_id,
                    "source_type": "epub",
                    "unit_index": 9,
                    "title": "Chapter",
                    "progress_unit": "sentence",
                    "progress_total": 20,
                    "detail_json": {
                        "document_path": "Text/a.xhtml",
                        "href": "Text/a.xhtml",
                        "physical_sentence_start": 0,
                        "physical_sentence_end": 20,
                    },
                }
            ]
        },
    )

    with pytest.raises(RuntimeError, match="Review reference migration"):
        await index_reading_content(db_session, generation=1)


@pytest.mark.asyncio
async def test_index_reading_content_rejects_identity_changed_without_model_version_bump(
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
    db_session.add(ContentIndexState(scope="reading", generation=1, status="running"))
    source_id = "epub:stable-remote-book.epub@u5:0"
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="epub",
            unit_index=0,
            title="Chapter",
            progress_unit="sentence",
            progress_total=10,
            detail_json={
                "document_path": "Text/chapter.xhtml",
                "href": "Text/chapter.xhtml",
                "toc_href": "Text/chapter.xhtml#chapter",
                "start_fragment": "chapter",
                "physical_sentence_start": 0,
                "physical_sentence_end": 10,
            },
            status="active",
            indexed_generation=0,
        )
    )
    await db_session.flush()
    _patch_epub_indexing(
        monkeypatch,
        [],
        {
            "remote-book.epub": [
                {
                    "source_id": source_id,
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter",
                    "progress_unit": "sentence",
                    "progress_total": 11,
                    "detail_json": {
                        "document_path": "Text/chapter.xhtml",
                        "href": "Text/chapter.xhtml",
                        "toc_href": "Text/chapter.xhtml#chapter",
                        "start_fragment": "chapter",
                        "physical_sentence_start": 0,
                        "physical_sentence_end": 11,
                    },
                },
                {
                    "source_id": "epub:stable-remote-book.epub@u5:1",
                    "source_type": "epub",
                    "unit_index": 1,
                    "title": "Unexpected chapter",
                    "progress_unit": "sentence",
                    "progress_total": 5,
                    "detail_json": {
                        "document_path": "Text/extra.xhtml",
                        "href": "Text/extra.xhtml",
                        "physical_sentence_start": 0,
                        "physical_sentence_end": 5,
                    },
                },
            ]
        },
    )

    with pytest.raises(
        RuntimeError,
        match="EPUB unit identity changed without a model version bump",
    ):
        await index_reading_content(db_session, generation=1)

    units = list((await db_session.scalars(select(SourceItemUnit))).all())
    assert len(units) == 1
    assert units[0].source_id == source_id
    assert units[0].status == "active"
    assert units[0].progress_total == 10
    assert units[0].indexed_generation == 0
    assert units[0].detail_json["physical_sentence_end"] == 10


@pytest.mark.asyncio
async def test_index_reading_content_allows_current_model_word_count_and_presentation_rebuild(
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
    source_id = "epub:stable-remote-book.epub@u5:0"
    identity_detail = {
        "document_path": "Text/chapter.xhtml",
        "href": "Text/chapter.xhtml",
        "toc_href": "Text/chapter.xhtml#chapter",
        "start_fragment": "chapter",
        "end_fragment": None,
        "physical_sentence_start": 0,
        "physical_sentence_end": 10,
        "document_spans": [
            {
                "document_path": "Text/chapter.xhtml",
                "physical_start": 0,
                "physical_end": 10,
                "logical_start": 0,
                "logical_end": 10,
            }
        ],
    }
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="epub",
            unit_index=0,
            title="Old title",
            progress_unit="sentence",
            progress_total=10,
            word_count=100,
            content_profile="prose",
            capabilities_json={"supports_sentence_study": True},
            detail_json={**identity_detail, "split_strategy": "old"},
            status="active",
            indexed_generation=0,
        )
    )
    await db_session.flush()
    _patch_epub_indexing(
        monkeypatch,
        [],
        {
            "remote-book.epub": [
                {
                    "source_id": source_id,
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "New title",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                    "word_count": 600,
                    "content_profile": "mixed",
                    "capabilities_json": {"supports_sentence_study": False},
                    "detail_json": {
                        **identity_detail,
                        "split_strategy": "new",
                        "epub_parse_report": {"quality_status": "ok"},
                    },
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    unit = await db_session.scalar(select(SourceItemUnit))
    assert stats["indexed_units"] == 1
    assert unit is not None
    assert unit.title == "New title"
    assert unit.word_count == 600
    assert unit.content_profile == "mixed"
    assert unit.capabilities_json == {"supports_sentence_study": False}


@pytest.mark.asyncio
async def test_index_reading_content_logs_progress(db_session, monkeypatch, caplog):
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
    _patch_epub_indexing(
        monkeypatch,
        [],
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
    caplog.set_level(
        logging.INFO,
        logger="app.services.content.reading.reading_content_indexer",
    )

    await index_reading_content(db_session, generation=7)

    assert "Reading index scan prepared: generation=7 items=1" in caplog.text
    assert "Reading index progress: generation=7 processed=1/1" in caplog.text
    assert "title=Book" in caplog.text
    assert "Reading index scan complete: generation=7" in caplog.text


@pytest.mark.asyncio
async def test_index_reading_content_summarizes_skipped_items_with_friendly_reasons(
    db_session, monkeypatch, caplog
):
    source = await _reading_source(db_session)
    cached = await _book_item(db_session, source, item_id="cached-book.epub")
    cached.detail_json = {
        "filename": "cached-book.epub",
        "index_status": "indexed",
        "index_fingerprint": reading_content_indexer._fingerprint(
            cached,
            "cached-book.epub",
        ),
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=cached.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    local_source = await _reading_source(
        db_session,
        source_id="builtin:reading:local",
    )
    await _book_item(
        db_session,
        local_source,
        item_id="local-doc",
        detail={"local_book_id": "local-doc", "source_format": "txt"},
    )
    calls = []
    _patch_epub_indexing(monkeypatch, calls, {})
    caplog.set_level(
        logging.INFO,
        logger="app.services.content.reading.reading_content_indexer",
    )

    stats = await index_reading_content(db_session, generation=8)

    assert calls == []
    assert stats["skipped"] == 2
    assert "Reading index progress:" not in caplog.text
    assert (
        "Reading index skipped items summary: generation=8 skipped=2 "
        "reasons={'already_indexed': 1, 'unsupported_local_format': 1}"
    ) in caplog.text


@pytest.mark.asyncio
async def test_index_reading_content_persists_runtime_progress_snapshot(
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
    db_session.add(
        ContentIndexState(
            scope="reading",
            generation=7,
            status="running",
            stats_json={},
        )
    )
    snapshots = []
    original_persist = reading_content_indexer._persist_index_progress

    async def capture_progress(db, *, commit):
        await original_persist(db, commit=commit)
        state = await db.scalar(
            select(ContentIndexState).where(ContentIndexState.scope == "reading")
        )
        snapshots.append(dict(state.stats_json or {}))

    _patch_epub_indexing(
        monkeypatch,
        [],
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
    monkeypatch.setattr(
        reading_content_indexer,
        "_persist_index_progress",
        capture_progress,
    )

    await index_reading_content(db_session, generation=7)

    assert any(
        snapshot.get("phase") == "building_units"
        and snapshot.get("processed_items") == 0
        and snapshot.get("total_items") == 1
        and snapshot.get("current_item", {}).get("title") == "Book"
        for snapshot in snapshots
    )
    state = await db_session.scalar(
        select(ContentIndexState).where(ContentIndexState.scope == "reading")
    )
    assert state.stats_json["phase"] == "complete"
    assert state.stats_json["processed_items"] == 1
    assert state.stats_json["total_items"] == 1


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
    monkeypatch.setattr(
        reading_content_indexer,
        "EPUB_UNIT_MODEL_VERSION",
        reading_content_indexer.EPUB_UNIT_MODEL_VERSION + 1,
    )
    second = reading_content_indexer._fingerprint(item, "book.epub")

    assert first != second


def test_reading_index_fingerprint_includes_epub_index_schema_version(monkeypatch):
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
    monkeypatch.setattr(
        reading_content_indexer,
        "EPUB_INDEX_SCHEMA_VERSION",
        reading_content_indexer.EPUB_INDEX_SCHEMA_VERSION + 1,
    )
    second = reading_content_indexer._fingerprint(item, "book.epub")

    assert first != second


@pytest.mark.asyncio
async def test_index_reading_content_ignores_remote_item_without_completed_download(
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
    assert stats["items"] == 0
    assert stats["skipped"] == 0
    assert item.detail_json == {"filename": "remote-book.epub"}


@pytest.mark.asyncio
async def test_index_reading_content_skips_non_convertible_local_book(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="local-book",
        detail={"local_book_id": "local-book", "source_format": "txt"},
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
async def test_index_reading_content_creates_page_unit_for_local_pdf(
    db_session, monkeypatch
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="pdf-item",
        detail={
            "local_book_id": "pdf-item",
            "source_format": "pdf",
            "filename": "sample.pdf",
        },
    )
    epub_calls = []
    pdf_calls = []
    _patch_epub_indexing(monkeypatch, epub_calls, {})
    _patch_pdf_indexing(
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

    unit = await db_session.scalar(select(SourceItemUnit))
    await db_session.refresh(item)
    assert epub_calls == []
    assert pdf_calls == [("pdf-item", "sample.pdf")]
    assert stats["indexed_units"] == 1
    assert unit.source_id == "pdf:pdf-item:0"
    assert unit.source_type == "pdf"
    assert unit.progress_unit == "page"
    assert unit.progress_total == 12
    assert item.detail_json["index_status"] == "indexed"
    assert item.detail_json["indexed_pdf_item_id"] == "stable-pdf-item"
    assert item.detail_json["indexed_units"] == 1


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
async def test_index_reading_content_retries_failed_local_conversion_after_source_changes(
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
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "local-cache/local-book-drm.epub": [
                {
                    "source_id": "epub:stable-local-book-drm:0",
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter 1",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=2)

    await db_session.refresh(item)
    assert materialized == ["local-book-drm"]
    assert calls == ["local-cache/local-book-drm.epub"]
    assert stats["indexed_items"] == 1
    assert item.detail_json["index_status"] == "indexed"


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
async def test_index_reading_content_skips_current_indexed_item_on_rerun(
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
    state = ContentIndexState(
        scope="reading",
        generation=1,
        status="running",
        stats_json={},
    )
    db_session.add(state)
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
    state.generation = 2
    state.status = "running"
    await db_session.flush()
    second_stats = await index_reading_content(db_session, generation=2)

    unit = await db_session.scalar(select(SourceItemUnit))
    assert calls == ["remote-book.epub"]
    assert second_stats["skipped"] == 1
    assert second_stats["indexed_units"] == 0
    assert unit.status == "active"


@pytest.mark.asyncio
async def test_index_reading_content_skips_current_local_book_after_source_refresh(
    db_session, monkeypatch
):
    source = await _reading_source(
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
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "library_rel_path": "books/local-book.epub",
            "epub_filename": "local-cache/local-book.epub",
            "index_status": "indexed",
            "indexed_units": 1,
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
        lambda: [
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
    item.checksum = "changed-checksum"
    await db_session.flush()
    await index_reading_content(db_session, generation=2)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    unit = await db_session.scalar(select(SourceItemUnit))
    assert count == 1
    assert unit.title == "Chapter One"
    assert unit.progress_total == 12
    assert unit.indexed_generation == 2


@pytest.mark.asyncio
async def test_index_reading_content_reindexes_indexed_epub_missing_word_count(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=0,
            status="active",
        )
    )
    await db_session.flush()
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
                    "word_count": 600,
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=2)

    unit = await db_session.scalar(select(SourceItemUnit))
    assert calls == ["remote-book.epub"]
    assert stats["indexed_units"] == 1
    assert unit is not None
    assert unit.word_count == 600
    assert unit.indexed_generation == 2
    assert (
        item.detail_json["epub_word_count_model_version"]
        == reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION
    )


@pytest.mark.asyncio
async def test_index_reading_content_does_not_rebuild_current_word_count_version_zero_units(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
        "epub_word_count_model_version": reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION,
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=0,
            status="active",
        )
    )
    await db_session.flush()
    calls = []
    _patch_epub_indexing(monkeypatch, calls, {"remote-book.epub": []})

    stats = await index_reading_content(db_session, generation=3)

    assert calls == []
    assert stats["indexed_units"] == 0
    assert stats["skipped"] == 1


@pytest.mark.asyncio
async def test_index_reading_content_legacy_zero_word_backfill_is_idempotent_across_scans(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=0,
            status="active",
        )
    )
    await db_session.flush()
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
                    "word_count": 0,
                }
            ]
        },
    )

    first_stats = await index_reading_content(db_session, generation=3)
    second_stats = await index_reading_content(db_session, generation=4)

    assert calls == ["remote-book.epub"]
    assert first_stats["indexed_units"] == 1
    assert second_stats["indexed_units"] == 0
    assert second_stats["skipped"] == 1
    assert (
        item.detail_json["epub_word_count_model_version"]
        == reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION
    )


@pytest.mark.asyncio
async def test_index_reading_content_marks_positive_legacy_word_counts_without_rebuild(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=600,
            status="active",
        )
    )
    await db_session.flush()
    calls = []
    _patch_epub_indexing(monkeypatch, calls, {"remote-book.epub": []})

    stats = await index_reading_content(db_session, generation=4)

    assert calls == []
    assert stats["indexed_units"] == 0
    assert stats["skipped"] == 1
    assert (
        item.detail_json["epub_word_count_model_version"]
        == reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION
    )


@pytest.mark.asyncio
async def test_index_reading_content_rebuilds_stale_word_count_version(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
        "epub_word_count_model_version": 0,
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=600,
            status="active",
        )
    )
    await db_session.flush()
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
                    "word_count": 700,
                }
            ]
        },
    )

    await index_reading_content(db_session, generation=5)

    unit = await db_session.scalar(select(SourceItemUnit))
    assert calls == ["remote-book.epub"]
    assert unit.word_count == 700
    assert (
        item.detail_json["epub_word_count_model_version"]
        == reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION
    )


@pytest.mark.asyncio
async def test_index_reading_content_keeps_future_word_count_version_without_rebuild(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    future_version = reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION + 1
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
        "epub_word_count_model_version": future_version,
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=0,
            status="active",
        )
    )
    await db_session.flush()
    calls = []
    _patch_epub_indexing(monkeypatch, calls, {"remote-book.epub": []})

    await index_reading_content(db_session, generation=6)

    assert calls == []
    assert item.detail_json["epub_word_count_model_version"] == future_version


@pytest.mark.asyncio
async def test_index_reading_content_does_not_mark_word_count_version_on_failed_rebuild(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:stable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=0,
            status="active",
        )
    )
    await db_session.flush()

    def raise_builder(_filename):
        raise RuntimeError("boom")

    monkeypatch.setattr(
        reading_content_indexer, "_build_entries_for_filename", raise_builder
    )

    stats = await index_reading_content(db_session, generation=7)

    assert stats["failed"] == 1
    assert item.detail_json["index_status"] == "failed"
    assert "epub_word_count_model_version" not in item.detail_json


@pytest.mark.asyncio
async def test_index_reading_content_does_not_set_epub_word_count_version_for_pdf(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session, source_id="builtin:reading:local")
    item = await _book_item(
        db_session,
        source,
        item_id="pdf-item",
        detail={
            "local_book_id": "pdf-item",
            "source_format": "pdf",
            "filename": "sample.pdf",
        },
    )
    _patch_pdf_indexing(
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


@pytest.mark.asyncio
async def test_index_reading_content_cleans_stale_units_before_marking_item_indexed(
    db_session,
    monkeypatch,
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
    _patch_epub_indexing(
        monkeypatch,
        [],
        {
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
        },
    )
    cleanup_statuses = []

    async def capture_cleanup(db, *, scope, source_item_ids, generation):
        assert db is db_session
        assert scope == "reading"
        assert source_item_ids == [item.id]
        assert generation == 1
        cleanup_statuses.append(item.detail_json.get("index_status"))

    monkeypatch.setattr(reading_content_indexer, "cleanup_stale_units", capture_cleanup)

    await index_reading_content(db_session, generation=1)

    assert cleanup_statuses[0] == "indexing"


@pytest.mark.asyncio
async def test_index_reading_content_marks_items_with_too_many_units_without_writing_units(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="huge-book.epub")
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    monkeypatch.setattr(reading_content_indexer, "MAX_READING_INDEX_UNITS_PER_ITEM", 2)
    _patch_epub_indexing(
        monkeypatch,
        [],
        {
            "huge-book.epub": [
                {
                    "source_id": f"epub:huge:{index}",
                    "source_type": "epub",
                    "unit_index": index,
                    "title": f"Chapter {index}",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                }
                for index in range(3)
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert count == 0
    assert stats["too_many_units"] == 1
    assert item.detail_json["index_status"] == "too_many_units"
    assert "3 units exceeds limit 2" in item.detail_json["index_error"]


@pytest.mark.asyncio
async def test_index_reading_content_reindexes_previous_too_many_units_within_current_limit(
    db_session,
    monkeypatch,
):
    source = await _reading_source(db_session)
    item = await _book_item(db_session, source, item_id="huge-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "huge-book.epub")
    item.detail_json = {
        "filename": "huge-book.epub",
        "index_status": "too_many_units",
        "index_fingerprint": fingerprint,
        "indexed_units": 3,
        "index_error": "3 units exceeds limit 2",
    }
    db_session.add(
        DownloadRecord(
            user_id="u1",
            source_db_id=source.id,
            item_db_id=item.id,
            storage_backend="server_fs",
            status="completed",
        )
    )
    monkeypatch.setattr(reading_content_indexer, "MAX_READING_INDEX_UNITS_PER_ITEM", 10)
    calls = []
    _patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "huge-book.epub": [
                {
                    "source_id": f"epub:huge:{index}",
                    "source_type": "epub",
                    "unit_index": index,
                    "title": f"Chapter {index}",
                    "progress_unit": "sentence",
                    "progress_total": 10,
                    "content_profile": "prose",
                    "capabilities_json": {"supports_sentence_study": True},
                    "detail_json": {"filename": "huge-book.epub"},
                }
                for index in range(3)
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=2)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    assert calls == ["huge-book.epub"]
    assert count == 3
    assert stats["indexed_units"] == 3
    assert stats["too_many_units"] == 0
    assert item.detail_json["index_status"] == "indexed"
