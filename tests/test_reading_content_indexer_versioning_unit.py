from types import SimpleNamespace

import pytest
from app.services.content.core.content_payloads import (
    source_unit_content_options,
)
from sqlalchemy import select

from app.models.orm import (
    ContentIndexState,
    ContentParseReport,
    SourceItem,
    SourceItemUnit,
)

from app.services.content.reading import reading_content_indexer
from app.services.content.reading.reading_content_indexer import index_reading_content
from app.services.content_providers.epub import artifact as epub_artifact
from app.services.core.process_isolation import FreshProcessLimitError
from app.services.core.source_id import build_epub_source_id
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


def test_pdf_unit_model_version_requires_verified_load_policy_units():
    assert reading_content_indexer.PDF_UNIT_MODEL_VERSION == 4


@pytest.mark.parametrize("tree", [False, True])
def test_pdf_index_manifest_persists_verified_load_policy(monkeypatch, tree):
    policy = {
        "version": 2 if tree else 1,
        "mode": "verified_tree_direct" if tree else "verified_flat_direct",
        "page_count": 12,
    }
    if tree:
        policy["root"] = {
            "ref": [2, 0],
            "count": 12,
            "kids": [
                {
                    "ref": [3, 0],
                    "count": 12,
                    "kids": [
                        {"ref": [index + 4, 0], "count": 1} for index in range(12)
                    ],
                }
            ],
        }

    class _Provider:
        def get_units(self, *args, **kwargs):
            assert args == ("book.pdf",)
            assert kwargs["expected_document_revision"] == "sha256:" + "a" * 64
            return {
                "units": [
                    {
                        "source_id": "pdf:book.pdf:0",
                        "index": 0,
                        "title": "Book",
                        "progress_unit": "page",
                        "progress_total": 12,
                        "content_profile": "fixed_layout",
                        "capabilities": {},
                        "pdf_load_policy": policy,
                    }
                ]
            }

    monkeypatch.setattr(reading_content_indexer, "PdfProvider", _Provider)
    request = reading_content_indexer.PdfIndexManifestRequest(
        item_id="book.pdf",
        filename="book.pdf",
        document_revision="sha256:" + "a" * 64,
        source_size_bytes=123,
        source_mtime_ns=456,
    )

    item_id, entries = (
        reading_content_indexer._build_pdf_unit_index_entries_from_request(request)
    )

    assert item_id == "book.pdf"
    assert entries[0]["detail_json"]["pdf_unit_model_version"] == 4
    assert entries[0]["detail_json"]["pdf_load_policy"] == policy
    assert entries[0]["source_id"] == "pdf:book.pdf:0"
    assert entries[0]["detail_json"]["document_revision"] == request.document_revision


@pytest.mark.asyncio
async def test_pdf_index_manifest_uses_bounded_fresh_process(monkeypatch):
    item = SourceItem(
        item_id="book.pdf",
        title="Book",
        item_type="book",
        status="active",
        checksum="sha256:" + "a" * 64,
        size_bytes=123,
        detail_json={
            "source_format": "pdf",
            "source_mtime_ns": 456,
        },
    )
    sentinel = ("book.pdf", [{"source_id": "pdf:book.pdf:0"}])
    calls = []

    async def _run(func, *args, **kwargs):
        calls.append((func, args, kwargs))
        return sentinel

    monkeypatch.setattr(reading_content_indexer, "run_in_fresh_process", _run)
    monkeypatch.setattr(
        reading_content_indexer.settings,
        "CONTENT_INDEX_PDF_WORKER_TIMEOUT_SECONDS",
        37,
        raising=False,
    )
    monkeypatch.setattr(
        reading_content_indexer.settings,
        "CONTENT_INDEX_PDF_WORKER_MAX_RSS_BYTES",
        234_567,
        raising=False,
    )

    result = await reading_content_indexer._build_pdf_manifest_in_fresh_process(
        item,
        "book.pdf",
    )

    assert result == sentinel
    assert len(calls) == 1
    func, args, kwargs = calls[0]
    assert func is reading_content_indexer._build_pdf_unit_index_entries_from_request
    request = args[0]
    assert request.item_id == "book.pdf"
    assert request.filename == "book.pdf"
    assert request.document_revision == "sha256:" + "a" * 64
    assert request.source_size_bytes == 123
    assert request.source_mtime_ns == 456
    assert kwargs == {
        "timeout_seconds": 37,
        "max_rss_bytes": 234_567,
    }


def test_epub_semantic_versions_cover_green_css_semantics_change():
    # Green-CSS semantics first required these versions; later parser work may
    # advance them but must never return to a pre-CSS identity.
    assert reading_content_indexer.EPUB_UNIT_MODEL_VERSION >= 8
    assert epub_artifact.EPUB_ARTIFACT_SCHEMA_VERSION >= 4
    assert epub_artifact.EPUB_PARSER_SCHEMA_VERSION >= 6
    assert epub_artifact.EPUB_RICH_DOCUMENT_SCHEMA_VERSION >= 5
    assert reading_content_indexer.EPUB_INDEX_SCHEMA_VERSION >= 5


def test_stale_epub_projection_schema_allows_local_rebuild():
    item = SimpleNamespace(
        detail_json={
            "epub_parser_schema_version": 5,
            "epub_document_schema_version": 4,
            "epub_index_schema_version": 5,
        }
    )

    assert reading_content_indexer._has_stale_epub_projection_schema(item) is True


def test_non_stale_epub_projection_keeps_identity_guard():
    current = SimpleNamespace(
        detail_json={
            "epub_parser_schema_version": reading_content_indexer.EPUB_PARSER_SCHEMA_VERSION,
            "epub_document_schema_version": reading_content_indexer.EPUB_RICH_DOCUMENT_SCHEMA_VERSION,
            "epub_index_schema_version": reading_content_indexer.EPUB_INDEX_SCHEMA_VERSION,
        }
    )
    unversioned = SimpleNamespace(detail_json={})
    malformed = SimpleNamespace(detail_json={"epub_parser_schema_version": "bad"})
    newer = SimpleNamespace(
        detail_json={
            "epub_index_schema_version": reading_content_indexer.EPUB_INDEX_SCHEMA_VERSION
            + 1
        }
    )

    for item in (current, unversioned, malformed, newer):
        assert reading_content_indexer._has_stale_epub_projection_schema(item) is False


@pytest.mark.parametrize(
    "version_name",
    [
        "EPUB_UNIT_MODEL_VERSION",
        "EPUB_ARTIFACT_SCHEMA_VERSION",
        "EPUB_PARSER_SCHEMA_VERSION",
        "EPUB_RICH_DOCUMENT_SCHEMA_VERSION",
        "EPUB_INDEX_SCHEMA_VERSION",
    ],
)
def test_reading_index_fingerprint_includes_epub_schema_identity(
    monkeypatch, version_name
):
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
        epub_artifact,
        version_name,
        getattr(epub_artifact, version_name) + 1,
    )
    second = reading_content_indexer._fingerprint(item, "book.epub")

    assert first != second


@pytest.mark.asyncio
async def test_active_epub_unit_snapshots_omit_repeated_parse_report(db_session):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=2,
            detail_json={
                "artifact_key": "a" * 64,
                "document_path": "text/chapter.xhtml",
                "physical_sentence_start": 0,
                "physical_sentence_end": 2,
                "sentence_anchor_digest": "digest",
                "document_spans": [
                    {
                        "document_path": "text/chapter.xhtml",
                        "physical_start": 0,
                        "physical_end": 2,
                        "logical_start": 0,
                        "logical_end": 2,
                        "sentence_anchor_digest": "digest",
                    }
                ],
                "epub_parse_report": {"large": "x" * (1024 * 1024)},
            },
            status="active",
        )
    )
    await db_session.flush()

    snapshots = await reading_content_indexer._load_active_epub_unit_snapshots(
        db_session, item.id
    )

    assert len(snapshots) == 1
    detail = snapshots[0]["detail_json"]
    assert detail["artifact_key"] == "a" * 64
    assert detail["document_path"] == "text/chapter.xhtml"
    assert detail["document_spans"][0]["sentence_anchor_digest"] == "digest"
    assert "epub_parse_report" not in detail


@pytest.mark.asyncio
async def test_successful_rebuild_removes_legacy_per_unit_parse_report(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source)
    item.active_epub_artifact_key = "b" * 64
    mark_instance_library_book(db_session, source, item)
    identity_detail = {
        "document_path": "text/chapter.xhtml",
        "physical_sentence_start": 0,
        "physical_sentence_end": 2,
        "sentence_anchor_digest": "digest",
    }
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=2,
            detail_json={
                "artifact_key": "b" * 64,
                "epub_parse_report": {"large": "x" * (1024 * 1024)},
                **identity_detail,
            },
            status="active",
        )
    )
    await db_session.flush()
    patch_epub_indexing(
        monkeypatch,
        [],
        {
            "book.epub": [
                epub_unit_entry(
                    artifact_key="a" * 64,
                    progress_total=2,
                    detail_json=identity_detail,
                )
            ]
        },
        candidate_details_by_filename={
            "book.epub": {
                "parse_report": {"quality_status": "ready"},
                "parse_quality_status": "ready",
            }
        },
    )

    stats = await index_reading_content(db_session, generation=1)

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert stats["indexed_items"] == 1
    assert item.active_epub_artifact_key == "a" * 64
    assert "epub_parse_report" not in item.detail_json
    retained = await db_session.get(
        ContentParseReport, item.detail_json["epub_parse_report_id"]
    )
    assert retained.report_json == {"quality_status": "ready"}
    assert unit is not None
    assert "epub_parse_report" not in unit.detail_json


@pytest.mark.asyncio
async def test_index_reading_content_skips_current_indexed_item_on_rerun(
    db_session, monkeypatch
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    mark_instance_library_book(db_session, source, item)
    state = ContentIndexState(
        scope="reading",
        generation=1,
        status="running",
        stats_json={},
    )
    db_session.add(state)
    calls = []
    entries_by_filename = {"remote-book.epub": [epub_unit_entry()]}
    patch_epub_indexing(monkeypatch, calls, entries_by_filename)

    await index_reading_content(db_session, generation=1)
    state.generation = 2
    state.status = "running"
    await db_session.flush()
    second_stats = await index_reading_content(db_session, generation=2)

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert calls == ["remote-book.epub"]
    assert second_stats["skipped"] == 1
    assert second_stats["indexed_units"] == 0
    assert unit.status == "active"


@pytest.mark.asyncio
async def test_index_reading_content_reindexes_indexed_epub_missing_word_count(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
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
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"remote-book.epub": [epub_unit_entry(word_count=600)]},
    )

    stats = await index_reading_content(db_session, generation=2)

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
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
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.active_epub_artifact_key = "a" * 64
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
        "epub_word_count_model_version": reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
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
    patch_epub_indexing(monkeypatch, calls, {"remote-book.epub": []})

    stats = await index_reading_content(db_session, generation=3)

    assert calls == []
    assert stats["indexed_units"] == 0
    assert stats["skipped"] == 1


@pytest.mark.asyncio
async def test_index_reading_content_legacy_zero_word_backfill_is_idempotent_across_scans(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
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
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"remote-book.epub": [epub_unit_entry(word_count=0)]},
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
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    item.active_epub_artifact_key = "a" * 64
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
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
    patch_epub_indexing(monkeypatch, calls, {"remote-book.epub": []})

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
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    old_artifact_key = "b" * 64
    item.active_epub_artifact_key = old_artifact_key
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
        "epub_word_count_model_version": 0,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=600,
            detail_json={"artifact_key": old_artifact_key},
            status="active",
        )
    )
    await db_session.flush()
    calls = []
    retained: list[str] = []
    monkeypatch.setattr(
        reading_content_indexer,
        "_retain_epub_artifact_for_grace",
        retained.append,
    )
    patch_epub_indexing(
        monkeypatch,
        calls,
        {"remote-book.epub": [epub_unit_entry(word_count=700)]},
    )

    await index_reading_content(db_session, generation=5)

    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert calls == ["remote-book.epub"]
    assert unit.word_count == 700
    assert item.active_epub_artifact_key == "a" * 64
    assert retained == [old_artifact_key]
    assert (
        item.detail_json["epub_word_count_model_version"]
        == reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION
    )


@pytest.mark.asyncio
async def test_index_reading_content_keeps_future_word_count_version_without_rebuild(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    future_version = reading_content_indexer.EPUB_WORD_COUNT_MODEL_VERSION + 1
    item.active_epub_artifact_key = "a" * 64
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
        "epub_word_count_model_version": future_version,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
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
    patch_epub_indexing(monkeypatch, calls, {"remote-book.epub": []})

    await index_reading_content(db_session, generation=6)

    assert calls == []
    assert item.detail_json["epub_word_count_model_version"] == future_version


@pytest.mark.asyncio
async def test_index_reading_content_does_not_mark_word_count_version_on_failed_rebuild(
    db_session,
    monkeypatch,
):
    source = await create_reading_source(db_session)
    item = await create_book_item(db_session, source, item_id="remote-book.epub")
    fingerprint = reading_content_indexer._fingerprint(item, "remote-book.epub")
    old_artifact_key = "b" * 64
    item.active_epub_artifact_key = old_artifact_key
    item.detail_json = {
        "filename": "remote-book.epub",
        "index_status": "indexed",
        "index_fingerprint": fingerprint,
        "indexed_units": 1,
    }
    mark_instance_library_book(db_session, source, item)
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=build_epub_source_id("stable-book", 0),
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=10,
            word_count=0,
            detail_json={"artifact_key": old_artifact_key},
            status="active",
        )
    )
    await db_session.flush()

    async def raise_builder(_filename):
        raise RuntimeError("boom")

    monkeypatch.setattr(
        reading_content_indexer,
        "_build_epub_candidate_in_fresh_process",
        raise_builder,
    )

    stats = await index_reading_content(db_session, generation=7)

    assert stats["failed"] == 1
    assert item.detail_json["index_status"] == "indexed"
    candidate = item.detail_json["epub_artifact_candidate"]
    assert candidate["status"] == "failed"
    assert candidate["error"] == "boom"
    assert candidate["updated_at"]
    assert item.active_epub_artifact_key == old_artifact_key
    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert unit is not None
    assert unit.status == "active"
    assert unit.detail_json["artifact_key"] == old_artifact_key
    assert "epub_word_count_model_version" not in item.detail_json

    async def raise_worker_limit(_filename):
        raise FreshProcessLimitError(
            limit_kind="rss",
            limit_value=768 * 1024 * 1024,
            observed_value=800 * 1024 * 1024,
        )

    monkeypatch.setattr(
        reading_content_indexer,
        "_build_epub_candidate_in_fresh_process",
        raise_worker_limit,
    )

    limited_stats = await index_reading_content(db_session, generation=8)

    assert limited_stats["failed"] == 1
    assert limited_stats["worker_limited"] == 1
    candidate = item.detail_json["epub_artifact_candidate"]
    assert candidate["status"] == "failed"
    assert candidate["failure_code"] == "worker_resource_limit"
    assert "exceeded RSS limit" in candidate["error"]
    assert item.active_epub_artifact_key == old_artifact_key
