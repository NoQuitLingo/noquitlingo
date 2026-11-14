import logging
import pytest
from app.services.content.core.content_payloads import (
    get_source_item_content,
)
from sqlalchemy import event, func, select

from app.models.orm import ContentIndexState, ContentParseReport, SourceItemUnit

from app.services.content.reading import reading_content_indexer
from app.services.content.reading.reading_content_indexer import index_reading_content
from tests.helpers.reading_indexer_fixtures import (
    mark_instance_library_book,
    create_book_item,
    create_reading_source,
    epub_unit_entry,
    patch_epub_indexing,
    skip_builtin_reading_refresh,
)


@pytest.fixture(autouse=True)
def _skip_builtin_reading_refresh(monkeypatch):
    skip_builtin_reading_refresh(monkeypatch)


@pytest.mark.asyncio
async def test_index_reading_content_logs_progress(db_session, monkeypatch, caplog):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    patch_epub_indexing(
        monkeypatch,
        [],
        {
            "remote-book.epub": [
                epub_unit_entry(
                    content_profile="prose",
                    capabilities_json={"supports_sentence_study": True},
                    detail_json={"filename": "remote-book.epub"},
                )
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
    source = await create_reading_source(db_session)
    cached = await create_book_item(db_session, source, item_id="cached-book.epub")
    cached.active_epub_artifact_key = "a" * 64
    cached.detail_json = {
        "filename": "cached-book.epub",
        "index_status": "indexed",
        "index_fingerprint": reading_content_indexer._fingerprint(
            cached,
            "cached-book.epub",
        ),
    }
    mark_instance_library_book(db_session, source, cached)
    local_source = source
    await create_book_item(
        db_session,
        local_source,
        item_id="local-doc",
        detail={"local_book_id": "local-doc", "source_format": "txt"},
    )
    calls = []
    patch_epub_indexing(monkeypatch, calls, {})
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
async def test_current_epub_backfills_access_without_reindexing_or_pointer_change(
    db_session, db_engine, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="cached-book.epub")
    mark_instance_library_book(db_session, source, item)
    artifact_key = "a" * 64
    item.active_epub_artifact_key = artifact_key
    detail = dict(item.detail_json)
    detail.update(
        {
            "index_status": "indexed",
            "epub_word_count_model_version": (
                reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION
            ),
        }
    )
    item.detail_json = detail
    detail["index_fingerprint"] = reading_content_indexer._fingerprint(
        item,
        "cached-book.epub",
    )
    item.detail_json = detail
    original_detail = dict(detail)
    candidate_calls = []
    patch_epub_indexing(monkeypatch, candidate_calls, {})
    backfill_calls = []

    async def fake_backfill(artifact_keys, *, on_progress=None):
        observed_keys = set(artifact_keys)
        backfill_calls.append(observed_keys)
        summary = reading_content_indexer.EpubAccessSidecarBackfillSummary(
            active=1,
            created=1,
            created_bytes=321,
        )
        if on_progress is not None:
            await on_progress(summary, artifact_key)
        return summary

    monkeypatch.setattr(
        reading_content_indexer,
        "backfill_missing_epub_access_sidecars",
        fake_backfill,
    )

    selected_columns = set()

    def observe_columns(_conn, cursor, _statement, _parameters, _context, _many):
        selected_columns.update(column[0] for column in cursor.description or ())

    await db_session.flush()
    db_session.expire(item, ["detail_json", "resources_json"])
    event.listen(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    try:
        stats = await index_reading_content(db_session, generation=9)
    finally:
        event.remove(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    assert {"detail_json", "resources_json"}.isdisjoint(selected_columns)

    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert candidate_calls == []
    assert backfill_calls == [{artifact_key}]
    assert stats["skipped"] == 1
    assert stats["failed"] == 0
    assert stats["access_sidecars_active"] == 1
    assert stats["access_sidecars_created"] == 1
    assert stats["access_sidecar_bytes_created"] == 321
    assert item.active_epub_artifact_key == artifact_key
    assert item.detail_json == original_detail


@pytest.mark.asyncio
async def test_index_reading_content_persists_runtime_progress_snapshot(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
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

    patch_epub_indexing(
        monkeypatch,
        [],
        {
            "remote-book.epub": [
                epub_unit_entry(
                    content_profile="prose",
                    capabilities_json={"supports_sentence_study": True},
                    detail_json={"filename": "remote-book.epub"},
                )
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
    assert any(
        snapshot.get("phase") == "backfilling_access_sidecars"
        and snapshot.get("access_sidecars_active") == 1
        for snapshot in snapshots
    )
    state = await db_session.scalar(
        select(ContentIndexState).where(ContentIndexState.scope == "reading")
    )
    assert state.stats_json["phase"] == "complete"
    assert state.stats_json["processed_items"] == 1
    assert state.stats_json["total_items"] == 1


@pytest.mark.asyncio
async def test_index_reading_content_ignores_remote_reading_item(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session, source_id="reading:remote")
    item = await create_book_item(
        db_session,
        source,
        item_id="remote-book.epub",
        detail={"filename": "remote-book.epub"},
    )
    calls = []
    patch_epub_indexing(monkeypatch, calls, {})

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert calls == []
    assert count == 0
    assert stats["items"] == 0
    assert stats["skipped"] == 0
    assert item.detail_json == {"filename": "remote-book.epub"}


@pytest.mark.asyncio
async def test_indexer_privately_includes_only_managed_processing_items(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session)
    digest = "ab" + "c" * 62
    managed = await create_book_item(
        db_session,
        source,
        item_id="managed-book",
        detail={
            "filename": "managed.epub",
            "local_book_id": "managed-book",
            "source_format": "epub",
            "ingest_origin": "user_upload",
            "upload_asset_sha256": digest,
        },
    )
    managed.status = "processing"
    ordinary = await create_book_item(
        db_session,
        source,
        item_id="ordinary-book",
        detail={
            "filename": "ordinary.epub",
            "local_book_id": "ordinary-book",
            "source_format": "epub",
        },
    )
    ordinary.status = "processing"
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"managed.epub": [epub_unit_entry(item_id="managed-book")]},
    )

    stats = await index_reading_content(db_session, generation=1)

    assert stats["items"] == 1
    assert calls == ["managed.epub"]
    await db_session.refresh(managed)
    await get_source_item_content(db_session, managed.id)
    await db_session.refresh(ordinary)
    await get_source_item_content(db_session, ordinary.id)
    assert managed.detail_json["index_status"] == "indexed"
    assert managed.status == "processing"
    assert ordinary.detail_json.get("index_status") is None
    assert ordinary.status == "processing"


@pytest.mark.asyncio
async def test_index_reading_content_cleans_stale_units_before_marking_item_indexed(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    patch_epub_indexing(
        monkeypatch,
        [],
        {"remote-book.epub": [epub_unit_entry()]},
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
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="huge-book.epub")
    mark_instance_library_book(db_session, source, item)
    monkeypatch.setattr(reading_content_indexer, "MAX_READING_INDEX_UNITS_PER_ITEM", 2)
    patch_epub_indexing(
        monkeypatch,
        [],
        {
            "huge-book.epub": [
                epub_unit_entry(
                    item_id="huge",
                    unit_index=index,
                    title=f"Chapter {index}",
                )
                for index in range(3)
            ]
        },
        candidate_details_by_filename={
            "huge-book.epub": {
                "parse_report": {
                    "quality_status": "degraded",
                    "warnings": ["many units"],
                }
            },
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert count == 0
    assert stats["too_many_units"] == 1
    assert item.detail_json["index_status"] == "too_many_units"
    assert "3 units exceeds limit 2" in item.detail_json["index_error"]
    assert "epub_parse_report" not in item.detail_json
    report = await db_session.get(
        ContentParseReport, item.detail_json["epub_parse_report_id"]
    )
    assert report.report_json == {
        "quality_status": "degraded",
        "warnings": ["many units"],
    }


@pytest.mark.asyncio
async def test_index_reading_content_reindexes_previous_too_many_units_within_current_limit(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="huge-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "huge-book.epub")
    item.detail_json = {
        "filename": "huge-book.epub",
        "index_status": "too_many_units",
        "index_fingerprint": fingerprint,
        "indexed_units": 3,
        "index_error": "3 units exceeds limit 2",
    }
    mark_instance_library_book(db_session, source, item)
    monkeypatch.setattr(reading_content_indexer, "MAX_READING_INDEX_UNITS_PER_ITEM", 10)
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "huge-book.epub": [
                epub_unit_entry(
                    item_id="huge",
                    unit_index=index,
                    title=f"Chapter {index}",
                    content_profile="prose",
                    capabilities_json={"supports_sentence_study": True},
                    detail_json={"filename": "huge-book.epub"},
                )
                for index in range(3)
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=2)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert calls == ["huge-book.epub"]
    assert count == 3
    assert stats["indexed_units"] == 3
    assert stats["too_many_units"] == 0
    assert item.detail_json["index_status"] == "indexed"
