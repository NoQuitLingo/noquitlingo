import logging
import os

import pytest
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
from app.models.orm import (
    ContentIndexState,
    ContentParseReport,
    ContentProgress,
    ContentProgressCursor,
    ReadingReviewItem,
    SentenceReviewItem,
    SourceItemUnit,
)

from app.services.content.reading import reading_content_indexer
from app.services.content.reading.epub_unit_migration import (
    EPUB_REFERENCE_MIGRATION_POLICY_VERSION,
)
from app.services.content.reading.reading_content_indexer import index_reading_content
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION, build_epub_source_id
from tests.helpers.process_worker_fixtures import current_process_id
from tests.helpers.reading_indexer_fixtures import (
    mark_instance_library_book,
    create_book_item,
    create_reading_source,
    epub_unit_entry,
    patch_epub_indexing,
    skip_builtin_reading_refresh,
)
from tests.review_test_factory import reading_review_item, sentence_review_item


@pytest.fixture(autouse=True)
def _skip_builtin_reading_refresh(monkeypatch):
    skip_builtin_reading_refresh(monkeypatch)


@pytest.mark.asyncio
async def test_epub_cpu_work_runs_outside_the_api_process():
    worker_pid = await run_in_fresh_process(current_process_id)

    assert worker_pid != os.getpid()


@pytest.mark.asyncio
@pytest.mark.parametrize("timeout", [0, 91])
async def test_epub_index_worker_uses_configured_resource_limits(monkeypatch, timeout):
    sentinel = object()
    observed = {}

    async def fake_run(func, *args, **kwargs):
        observed.update({"func": func, "args": args, **kwargs})
        return sentinel

    monkeypatch.setattr(reading_content_indexer, "run_in_fresh_process", fake_run)
    monkeypatch.setattr(
        reading_content_indexer.settings,
        "CONTENT_INDEX_EPUB_WORKER_TIMEOUT_SECONDS",
        timeout,
    )
    monkeypatch.setattr(
        reading_content_indexer.settings,
        "CONTENT_INDEX_EPUB_WORKER_MAX_RSS_BYTES",
        123_456,
    )

    result = await reading_content_indexer._build_epub_candidate_in_fresh_process(
        "book.epub"
    )

    assert result is sentinel
    assert observed == {
        "func": reading_content_indexer._build_entries_for_filename,
        "args": ("book.epub",),
        "timeout_seconds": timeout or None,
        "max_rss_bytes": 123_456,
    }


@pytest.mark.asyncio
async def test_index_reading_content_creates_units_for_instance_library_book(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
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

    stats = await index_reading_content(db_session, generation=1)

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert calls == ["remote-book.epub"]
    assert stats["indexed_units"] == 1
    assert unit is not None
    assert unit.source_item_id == item.id
    assert unit.source_id == build_epub_source_id("stable-book", 0)
    assert item.detail_json["index_status"] == "indexed"
    assert item.detail_json["indexed_epub_book_id"] == "stable-book"
    assert item.detail_json["epub_unit_model_version"] == EPUB_UNIT_MODEL_VERSION
    assert item.detail_json["epub_index_schema_version"] == 6
    assert item.active_epub_artifact_key == "a" * 64
    assert unit.detail_json["artifact_key"] == item.active_epub_artifact_key
    assert item.detail_json["epub_artifact_activation"]["result"] == "activated"


@pytest.mark.asyncio
async def test_publication_guard_is_after_worker_and_before_old_reference_snapshot(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    worker_calls = []
    patch_epub_indexing(
        monkeypatch,
        worker_calls,
        {
            "remote-book.epub": [
                epub_unit_entry(detail_json={"filename": "remote-book.epub"})
            ]
        },
    )
    order = []
    original_guard = reading_content_indexer.lock_content_publication
    original_snapshot = reading_content_indexer._load_active_epub_unit_snapshots

    async def guard(db, item_id):
        assert worker_calls == ["remote-book.epub"]
        order.append("guard")
        return await original_guard(db, item_id)

    async def snapshot(db, item_id):
        assert order == ["guard"]
        order.append("snapshot")
        return await original_snapshot(db, item_id)

    monkeypatch.setattr(reading_content_indexer, "lock_content_publication", guard)
    monkeypatch.setattr(
        reading_content_indexer, "_load_active_epub_unit_snapshots", snapshot
    )
    transaction = db_session.get_transaction()
    await index_reading_content(db_session, generation=1, commit_progress=False)
    assert order == ["guard", "snapshot"]
    assert db_session.get_transaction() is transaction
    assert transaction.is_active


@pytest.mark.asyncio
async def test_index_reading_content_rejects_zero_index_candidate_with_diagnostics(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    old_artifact_key = "b" * 64
    item.active_epub_artifact_key = old_artifact_key
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": "previous",
    }
    mark_instance_library_book(db_session, source, item)
    old_source_id = build_epub_source_id("stable-book", 0)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=old_source_id,
            source_type="epub",
            unit_index=0,
            title="Existing chapter",
            progress_unit="sentence",
            progress_total=10,
            detail_json={"artifact_key": old_artifact_key},
            status="active",
            indexed_generation=0,
        )
    )
    await db_session.flush()
    parse_report = {
        "quality_status": "degraded",
        "metrics": {"unit_count": 160, "useful_unit_count": 0},
    }
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"remote-book.epub": []},
        candidate_details_by_filename={
            "remote-book.epub": {
                "source_item_id": "stable-book",
                "article_count": 160,
                "parse_quality_status": "degraded",
                "parse_report": parse_report,
            }
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    candidate = item.detail_json["epub_artifact_candidate"]
    assert calls == ["remote-book.epub"]
    assert stats["failed"] == 1
    assert stats["indexed_items"] == 0
    assert item.active_epub_artifact_key == old_artifact_key
    assert item.detail_json["index_status"] == "indexed"
    assert candidate["status"] == "failed"
    assert candidate["error"] == (
        "EPUB produced zero indexable units: articles=160 "
        "quality=degraded useful_units=0"
    )
    assert candidate["parse_quality_status"] == "degraded"
    assert "parse_report" not in candidate
    retained = await db_session.get(ContentParseReport, candidate["parse_report_id"])
    assert retained.report_json == parse_report
    assert retained.source_item_id == item.id
    assert unit is not None
    assert unit.source_id == old_source_id
    assert unit.status == "active"
    assert unit.detail_json["artifact_key"] == old_artifact_key


@pytest.mark.asyncio
async def test_index_reading_content_marks_first_zero_index_candidate_failed(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    parse_report = {
        "quality_status": "degraded",
        "metrics": {"unit_count": 1, "useful_unit_count": 0},
    }
    patch_epub_indexing(
        monkeypatch,
        [],
        {"remote-book.epub": []},
        candidate_details_by_filename={
            "remote-book.epub": {
                "source_item_id": "stable-book",
                "article_count": 1,
                "parse_quality_status": "degraded",
                "parse_report": parse_report,
            }
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert stats["failed"] == 1
    assert item.active_epub_artifact_key is None
    assert item.detail_json["index_status"] == "failed"
    assert item.detail_json["indexed_units"] == 0
    assert item.detail_json["index_error"] == (
        "EPUB produced zero indexable units: articles=1 quality=degraded useful_units=0"
    )
    assert item.detail_json["epub_parse_quality_status"] == "degraded"
    assert "epub_parse_report" not in item.detail_json
    retained = await db_session.get(
        ContentParseReport, item.detail_json["epub_parse_report_id"]
    )
    assert retained.report_json == parse_report
    assert unit is None


@pytest.mark.asyncio
async def test_index_reading_content_migrates_legacy_epub_progress_by_locator(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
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
        sentence_review_item(
            user_id="u1",
            source_id="epub:stable-remote-book.epub@u2:4",
            sentence_index=70,
            sentence_text="Target sentence.",
            due_at=now,
        )
    )
    db_session.add(
        reading_review_item(
            user_id="u1",
            unit_source_id="epub:stable-remote-book.epub@u2:4",
            title="Legacy Chapter",
            due_at=now,
            metadata_json={},
        )
    )
    await db_session.flush()
    calls = []
    current_first_source_id = build_epub_source_id("stable-remote-book.epub", 8)
    current_second_source_id = build_epub_source_id("stable-remote-book.epub", 9)
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "remote-book.epub": [
                {
                    "source_id": current_first_source_id,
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
                    "source_id": current_second_source_id,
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
    review_item = await db_session.scalar(select(SentenceReviewItem))
    reading_review_item_row = await db_session.scalar(select(ReadingReviewItem))
    legacy_unit = await db_session.scalar(
        select(SourceItemUnit)
        .options(source_unit_content_options())
        .where(SourceItemUnit.unit_index == 4)
    )
    aliases = item.detail_json["epub_unit_aliases"]
    assert progress is not None
    assert progress.source_id == current_second_source_id
    assert progress.anchor_index == 30
    assert cursor is not None
    assert cursor.content_id == current_second_source_id
    assert cursor.locator["physical_sentence_index"] == 70
    assert review_item is not None
    assert review_item.source_id == current_second_source_id
    assert review_item.sentence_index == 30
    assert reading_review_item_row is not None
    assert reading_review_item_row.unit_source_id == current_second_source_id
    assert legacy_unit is not None
    assert legacy_unit.status == "inactive"
    assert aliases["target_unit_model_version"] == EPUB_UNIT_MODEL_VERSION
    assert (
        aliases["aliases"]["epub:stable-remote-book.epub@u2:4"]["default_source_id"]
        == current_second_source_id
    )
    assert item.detail_json["epub_unit_reference_migration"] == {
        "migrated_progress": 1,
        "merged_progress": 0,
        "unmapped_progress": 0,
        "migrated_cursors": 1,
        "merged_cursors": 0,
        "unmapped_cursors": 0,
        "migrated_review_items": 1,
        "exact_text_review_items": 0,
        "conflicted_review_items": 0,
        "unmapped_review_items": 0,
        "migrated_reading_review_items": 1,
        "conflicted_reading_review_items": 0,
        "unmapped_reading_review_items": 0,
        "migrated_reading_targets": 0,
        "unmapped_reading_targets": 0,
        "conflicted_reading_targets": 0,
        "unresolved_reading_targets": 0,
        "migrated_notes": 0,
        "conflicted_notes": 0,
        "unmapped_notes": 0,
    }


@pytest.mark.asyncio
async def test_index_reading_content_migrates_v7_progress_across_css_hidden_text(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": "v7",
        "epub_unit_model_version": 7,
        "epub_index_schema_version": 5,
    }
    mark_instance_library_book(db_session, source, item)
    old_source_id = "epub:stable-remote-book.epub@u7:0"
    current_source_id = build_epub_source_id("stable-remote-book.epub", 0)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=old_source_id,
            source_type="epub",
            unit_index=0,
            title="Chapter",
            progress_unit="sentence",
            progress_total=3,
            detail_json={
                "document_path": "Text/a.xhtml",
                "href": "Text/a.xhtml",
                "physical_sentence_start": 0,
                "physical_sentence_end": 3,
            },
            status="active",
            indexed_generation=0,
        )
    )
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="epub",
            source_id=old_source_id,
            anchor_kind="sentence",
            anchor_index=1,
            word_counted_total=0,
            is_completed=False,
        )
    )
    db_session.add(
        ContentProgressCursor(
            user_id="u1",
            source_type="epub",
            content_id=old_source_id,
            track_index=0,
            position_seconds=1,
            duration_seconds=3,
            is_finished=False,
            locator={"kind": "sentence", "sentence_index": 1},
        )
    )
    await db_session.flush()
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "remote-book.epub": [
                {
                    "source_id": current_source_id,
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Chapter",
                    "progress_unit": "sentence",
                    "progress_total": 2,
                    "detail_json": {
                        "document_path": "Text/a.xhtml",
                        "href": "Text/a.xhtml",
                        "physical_sentence_start": 0,
                        "physical_sentence_end": 2,
                        "previous_unit_model_version": 7,
                        "previous_sentence_anchor_pairs": [[0, 0], [2, 1]],
                    },
                }
            ]
        },
    )

    await index_reading_content(db_session, generation=1)

    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    assert progress is not None
    assert progress.source_id == current_source_id
    assert progress.anchor_index in {0, 1}
    assert cursor is not None
    assert cursor.content_id == current_source_id
    assert cursor.locator["sentence_index"] in {0, 1}
    assert cursor.locator["physical_sentence_index"] in {0, 1}
    alias_stats = item.detail_json["epub_unit_aliases"]["stats"]
    assert alias_stats["old_units"] == 1
    assert alias_stats["mapped_units"] == 1
    assert alias_stats["unmapped_units"] == 0
    assert alias_stats["total_sentence_anchors"] == 3
    assert alias_stats["mapped_sentence_anchors"] == 3
    assert alias_stats["approximate_sentence_anchors"] == 1
    reference_migration = item.detail_json["epub_unit_reference_migration"]
    assert reference_migration["migrated_progress"] == 1
    assert reference_migration["migrated_cursors"] == 1
    assert item.detail_json["epub_unit_model_version"] == EPUB_UNIT_MODEL_VERSION


@pytest.mark.asyncio
async def test_index_reading_content_rehearses_v5_migration_with_learning_references(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "migration_blocked",
        "index_fingerprint": "legacy",
        "epub_unit_model_version": 5,
        "epub_index_schema_version": 2,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(ContentIndexState(scope="reading", generation=1, status="running"))
    old_source_id = "epub:stable-remote-book.epub@u5:0"
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=old_source_id,
            source_type="epub",
            unit_index=0,
            title="Legacy Chapter",
            progress_unit="sentence",
            progress_total=4,
            detail_json={
                "document_path": "Text/a.xhtml",
                "href": "Text/a.xhtml",
                "physical_sentence_start": 0,
                "physical_sentence_end": 4,
                "sentence_anchor_digest": "legacy-digest",
            },
            status="active",
            indexed_generation=0,
        )
    )
    now = utc_now()
    db_session.add_all(
        [
            sentence_review_item(
                user_id="u1",
                source_id=old_source_id,
                sentence_index=2,
                sentence_text="Exact sentence.",
                due_at=now,
            ),
            reading_review_item(
                user_id="u1",
                unit_source_id=old_source_id,
                title="Legacy Chapter",
                due_at=now,
                metadata_json={},
            ),
            ContentProgress(
                user_id="u1",
                source_type="epub",
                source_id=old_source_id,
                anchor_kind="sentence",
                anchor_index=3,
                word_counted_total=0,
                is_completed=True,
                completed_at=now,
            ),
            ContentProgressCursor(
                user_id="u1",
                source_type="epub",
                content_id=old_source_id,
                track_index=0,
                position_seconds=4,
                duration_seconds=4,
                is_finished=True,
                last_mode="reading",
                locator={"kind": "sentence", "sentence_index": 3},
            ),
        ]
    )
    await db_session.flush()
    current_source_id = build_epub_source_id("stable-remote-book.epub", 0)
    patch_epub_indexing(
        monkeypatch,
        [],
        {
            "remote-book.epub": [
                {
                    "source_id": current_source_id,
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Legacy Chapter",
                    "progress_unit": "sentence",
                    "progress_total": 3,
                    "_migration_sentence_texts": [
                        "First sentence.",
                        "Middle sentence.",
                        "Exact sentence.",
                    ],
                    "detail_json": {
                        "document_path": "Text/a.xhtml",
                        "href": "Text/a.xhtml",
                        "physical_sentence_start": 0,
                        "physical_sentence_end": 3,
                        "sentence_anchor_digest": "current-digest",
                        "previous_unit_model_version": 5,
                        "previous_sentence_anchor_pairs": [],
                    },
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)
    await db_session.flush()

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    review = await db_session.scalar(select(SentenceReviewItem))
    reading_review = await db_session.scalar(select(ReadingReviewItem))
    progress = await db_session.scalar(select(ContentProgress))
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert stats["indexed_items"] == 1
    assert item.active_epub_artifact_key == "a" * 64
    assert item.detail_json["index_status"] == "indexed"
    assert (
        item.detail_json["epub_unit_reference_migration"]["exact_text_review_items"]
        == 1
    )
    assert unit is not None and unit.source_id == current_source_id
    assert "_migration_sentence_texts" not in unit.detail_json
    assert review is not None
    assert review.source_id == current_source_id
    assert review.sentence_index == 2
    assert reading_review is not None
    assert reading_review.unit_source_id == current_source_id
    assert progress is not None
    assert progress.source_id == current_source_id
    assert progress.is_completed is True
    assert progress.anchor_index == 2
    assert cursor is not None
    assert cursor.content_id == current_source_id
    assert cursor.is_finished is True
    assert cursor.position_seconds == 3
    assert cursor.duration_seconds == 3
    assert cursor.locator["sentence_index"] == 2


@pytest.mark.asyncio
async def test_index_reading_content_isolates_review_migration_conflict(
    db_session, monkeypatch, caplog
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    healthy_item = await create_book_item(
        db_session, source, item_id="healthy-book.epub"
    )
    mark_instance_library_book(db_session, source, healthy_item)
    old_artifact_key = "b" * 64
    item.active_epub_artifact_key = old_artifact_key
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": "previous",
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(ContentIndexState(scope="reading", generation=1, status="running"))
    old_source_id = "epub:stable-remote-book.epub@u3:2"
    current_source_id = build_epub_source_id("stable-remote-book.epub", 9)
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
                "artifact_key": old_artifact_key,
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
            sentence_review_item(
                user_id="u1",
                source_id=source_id,
                sentence_index=5,
                sentence_text="Target sentence.",
                due_at=now,
            )
            for source_id in (old_source_id, current_source_id)
        ]
    )
    await db_session.flush()
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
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
            ],
            "healthy-book.epub": [
                epub_unit_entry(
                    item_id="healthy-book",
                    artifact_key="c" * 64,
                    title="Healthy Chapter",
                )
            ],
        },
    )
    caplog.set_level(
        logging.INFO,
        logger="app.services.content.reading.reading_content_indexer",
    )

    stats = await index_reading_content(db_session, generation=1)

    old_unit = await db_session.scalar(
        select(SourceItemUnit)
        .options(source_unit_content_options())
        .where(SourceItemUnit.unit_index == 2)
    )
    healthy_unit = await db_session.scalar(
        select(SourceItemUnit)
        .options(source_unit_content_options())
        .where(SourceItemUnit.source_item_id == healthy_item.id)
    )
    assert stats["failed"] == 1
    assert stats["indexed_items"] == 1
    assert item.active_epub_artifact_key == old_artifact_key
    assert item.detail_json["index_status"] == "indexed"
    candidate = item.detail_json["epub_artifact_candidate"]
    assert candidate["status"] == "failed"
    assert candidate["failure_code"] == "reference_migration_blocked"
    assert candidate["fingerprint"]
    assert (
        candidate["migration_policy_version"] == EPUB_REFERENCE_MIGRATION_POLICY_VERSION
    )
    assert "EPUB reference migration cannot commit" in candidate["error"]
    assert old_unit is not None
    assert old_unit.source_id == old_source_id
    assert old_unit.detail_json["artifact_key"] == old_artifact_key
    assert healthy_unit is not None
    assert healthy_unit.title == "Healthy Chapter"
    assert calls == ["remote-book.epub", "healthy-book.epub"]
    assert "outcome=completed_with_failures" in caplog.text

    retry_stats = await index_reading_content(db_session, generation=2)

    assert calls == ["remote-book.epub", "healthy-book.epub"]
    assert retry_stats["skipped"] == 2
    assert retry_stats["failed"] == 1

    forced_stats = await index_reading_content(
        db_session,
        generation=3,
        force_candidate_retry=True,
    )

    assert calls == ["remote-book.epub", "healthy-book.epub", "remote-book.epub"]
    assert forced_stats["failed"] == 1

    stale_detail = dict(item.detail_json)
    stale_candidate = dict(stale_detail["epub_artifact_candidate"])
    stale_candidate["migration_policy_version"] = (
        EPUB_REFERENCE_MIGRATION_POLICY_VERSION - 1
    )
    stale_detail["epub_artifact_candidate"] = stale_candidate
    item.detail_json = stale_detail
    await db_session.flush()

    stale_policy_stats = await index_reading_content(db_session, generation=4)

    assert calls == [
        "remote-book.epub",
        "healthy-book.epub",
        "remote-book.epub",
        "remote-book.epub",
    ]
    assert stale_policy_stats["failed"] == 1

    item.checksum = "changed-checksum"
    await db_session.flush()

    changed_source_stats = await index_reading_content(db_session, generation=5)

    assert calls == [
        "remote-book.epub",
        "healthy-book.epub",
        "remote-book.epub",
        "remote-book.epub",
        "remote-book.epub",
    ]
    assert changed_source_stats["failed"] == 1


@pytest.mark.asyncio
async def test_index_reading_content_quarantines_unsafe_preartifact_migration(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": "legacy-fingerprint",
        "epub_unit_model_version": 5,
        "epub_index_schema_version": 2,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(ContentIndexState(scope="reading", generation=1, status="running"))
    old_source_id = "epub:stable-remote-book.epub@u5:0"
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=old_source_id,
            source_type="epub",
            unit_index=0,
            title="Legacy Chapter",
            progress_unit="sentence",
            progress_total=2,
            detail_json={
                "document_path": "Text/a.xhtml",
                "href": "Text/a.xhtml",
                "physical_sentence_start": 0,
                "physical_sentence_end": 2,
                "sentence_anchor_digest": "legacy-digest",
            },
            status="active",
            indexed_generation=0,
        )
    )
    now = utc_now()
    db_session.add(
        sentence_review_item(
            user_id="u1",
            source_id=old_source_id,
            sentence_index=1,
            sentence_text="Legacy combined sentence.",
            due_at=now,
        )
    )
    await db_session.flush()
    current_source_id = build_epub_source_id("stable-remote-book.epub", 0)
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "remote-book.epub": [
                {
                    "source_id": current_source_id,
                    "source_type": "epub",
                    "unit_index": 0,
                    "title": "Current Chapter",
                    "progress_unit": "sentence",
                    "progress_total": 3,
                    "detail_json": {
                        "document_path": "Text/b.xhtml",
                        "href": "Text/b.xhtml",
                        "physical_sentence_start": 0,
                        "physical_sentence_end": 3,
                        "sentence_anchor_digest": "current-digest",
                        "document_spans": [
                            {
                                "document_path": "Text/b.xhtml",
                                "physical_start": 0,
                                "physical_end": 3,
                                "logical_start": 0,
                                "logical_end": 3,
                                "sentence_anchor_digest": "current-digest",
                                "previous_unit_model_version": 5,
                                "previous_sentence_anchor_pairs": [],
                            }
                        ],
                    },
                }
            ]
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    unit = await db_session.scalar(
        select(SourceItemUnit)
        .options(source_unit_content_options())
        .where(SourceItemUnit.source_item_id == item.id)
    )
    review = await db_session.scalar(select(SentenceReviewItem))
    assert stats["failed"] == 1
    assert stats["indexed_items"] == 0
    assert item.active_epub_artifact_key is None
    assert item.detail_json["index_status"] == "migration_blocked"
    assert item.detail_json["epub_unit_model_version"] == 5
    assert item.detail_json["epub_index_schema_version"] == 2
    assert "epub_artifact_schema_version" not in item.detail_json
    assert (
        item.detail_json["epub_reference_migration_policy_version"]
        == EPUB_REFERENCE_MIGRATION_POLICY_VERSION
    )
    assert "unmapped_review_items=1" in item.detail_json["index_error"]
    assert unit is not None
    assert unit.source_id == old_source_id
    assert unit.status == "active"
    assert review is not None
    assert review.source_id == old_source_id
    assert review.sentence_index == 1
    assert calls == ["remote-book.epub"]

    retry_stats = await index_reading_content(db_session, generation=2)

    assert calls == ["remote-book.epub"]
    assert retry_stats["skipped"] == 1
    assert retry_stats["failed"] == 1

    stale_detail = dict(item.detail_json)
    stale_detail.pop("epub_reference_migration_policy_version")
    item.detail_json = stale_detail
    await db_session.flush()

    stale_retry_stats = await index_reading_content(db_session, generation=3)

    assert calls == ["remote-book.epub", "remote-book.epub"]
    assert stale_retry_stats["failed"] == 1


@pytest.mark.asyncio
async def test_index_reading_content_rejects_identity_changed_without_model_version_bump(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    db_session.add(ContentIndexState(scope="reading", generation=1, status="running"))
    source_id = build_epub_source_id("stable-remote-book.epub", 0)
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
    patch_epub_indexing(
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
                    "source_id": build_epub_source_id("stable-remote-book.epub", 1),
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

    units = list(
        (
            await db_session.scalars(
                select(SourceItemUnit).options(source_unit_content_options())
            )
        ).all()
    )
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
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    source_id = build_epub_source_id("stable-remote-book.epub", 0)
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
    patch_epub_indexing(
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

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert stats["indexed_units"] == 1
    assert unit is not None
    assert unit.title == "New title"
    assert unit.word_count == 600
    assert unit.content_profile == "mixed"
    assert unit.capabilities_json == {"supports_sentence_study": False}


@pytest.mark.asyncio
async def test_index_reading_content_keeps_report_body_outside_source_item(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    parse_report = {
        "quality_status": "degraded",
        "strategy": "spine_fallback",
        "warnings": ["collapsed_units"],
        "metrics": {"unit_count": 1},
    }
    calls = []
    patch_epub_indexing(
        monkeypatch,
        calls,
        {
            "remote-book.epub": [
                epub_unit_entry(
                    content_profile="mixed",
                    capabilities_json={"supports_sentence_study": False},
                    detail_json={
                        "filename": "remote-book.epub",
                        "epub_parse_quality_status": "degraded",
                        "epub_parse_report": parse_report,
                    },
                )
            ]
        },
    )

    await index_reading_content(db_session, generation=1)

    await db_session.refresh(item)
    await get_source_item_content(db_session, item.id)
    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert item.detail_json["epub_parse_quality_status"] == "degraded"
    assert "epub_parse_report" not in item.detail_json
    assert item.detail_json["epub_parse_warning_count"] == 1
    retained = await db_session.get(
        ContentParseReport, item.detail_json["epub_parse_report_id"]
    )
    assert retained.report_json == parse_report
    assert retained.document_revision == item.active_epub_artifact_key
    assert unit is not None
    assert "epub_parse_report" not in unit.detail_json


@pytest.mark.asyncio
async def test_index_reading_content_rerun_updates_units_without_duplicates(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    calls = []
    entries_by_filename = {"remote-book.epub": [epub_unit_entry(progress_total=12)]}
    patch_epub_indexing(monkeypatch, calls, entries_by_filename)

    await index_reading_content(db_session, generation=1)
    entries_by_filename["remote-book.epub"] = [
        epub_unit_entry(title="Chapter One", progress_total=12)
    ]
    item.checksum = "changed-checksum"
    await db_session.flush()
    await index_reading_content(db_session, generation=2)

    count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert count == 1
    assert unit.title == "Chapter One"
    assert unit.progress_total == 12
    assert unit.indexed_generation == 2
