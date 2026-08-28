from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.models.orm import ContentSource, SourceItem
from app.services.content.reading import reading_content_indexer
from app.services.content.reading.epub_index_builder import EpubIndexCandidate
from app.services.core.source_id import build_epub_source_id, parse_source_id


async def create_reading_source(
    db_session,
    *,
    source_id: str = "builtin:reading:local",
) -> ContentSource:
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


async def create_book_item(
    db_session,
    source: ContentSource,
    *,
    item_id: str = "book.epub",
    detail: dict[str, Any] | None = None,
) -> SourceItem:
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Book",
        item_type="book",
        status="active",
        detail_json=detail
        or {
            "filename": item_id,
            "local_book_id": item_id,
            "source_format": "epub",
        },
    )
    db_session.add(item)
    await db_session.flush()
    return item


def mark_instance_library_book(
    db_session,
    source: ContentSource,
    item: SourceItem,
    *,
    user_id: str = "u1",
) -> None:
    del db_session, user_id
    assert source.source_id == "builtin:reading:local"
    detail = dict(item.detail_json or {})
    detail.setdefault("filename", item.item_id)
    detail.setdefault("local_book_id", item.item_id)
    detail.setdefault("source_format", "epub")
    item.detail_json = detail


def epub_unit_entry(
    *,
    item_id: str = "stable-book",
    artifact_key: str = "a" * 64,
    unit_index: int = 0,
    title: str = "Chapter 1",
    progress_total: int = 10,
    word_count: int | None = None,
    content_profile: str | None = None,
    capabilities_json: Mapping[str, Any] | None = None,
    detail_json: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "source_id": build_epub_source_id(item_id, unit_index),
        "source_type": "epub",
        "unit_index": unit_index,
        "title": title,
        "progress_unit": "sentence",
        "progress_total": progress_total,
    }
    if word_count is not None:
        entry["word_count"] = word_count
    if content_profile is not None:
        entry["content_profile"] = content_profile
    if capabilities_json is not None:
        entry["capabilities_json"] = dict(capabilities_json)
    detail = {"artifact_key": artifact_key}
    if detail_json is not None:
        detail.update(detail_json)
    entry["detail_json"] = detail
    return entry


def patch_epub_indexing(
    monkeypatch,
    calls,
    entries_by_filename,
    *,
    candidate_details_by_filename=None,
):
    candidate_details_by_filename = candidate_details_by_filename or {}

    class FakeProvider:
        def get_book_id(self, filename):
            return f"stable-{filename}"

    def fake_candidate_builder(provider, filename):
        calls.append(filename)
        entries = entries_by_filename[filename]
        for entry in entries:
            detail = dict(entry.get("detail_json") or {})
            detail.setdefault("artifact_key", "a" * 64)
            entry["detail_json"] = detail
        candidate_detail = dict(candidate_details_by_filename.get(filename) or {})
        first_entry_detail = next(
            (
                detail
                for entry in entries
                if isinstance((detail := entry.get("detail_json")), dict)
            ),
            {},
        )
        parsed = next(
            (
                parsed
                for entry in entries
                if (parsed := parse_source_id(str(entry.get("source_id") or "")))
                is not None
                and parsed.source_type == "epub"
            ),
            None,
        )
        source_item_id = str(
            candidate_detail.get("source_item_id")
            or (parsed.item_id if parsed else provider.get_book_id(filename))
        )
        parse_report = dict(
            candidate_detail.get("parse_report")
            or first_entry_detail.get("epub_parse_report")
            or {}
        )
        parse_quality_status = candidate_detail.get(
            "parse_quality_status",
            first_entry_detail.get("epub_parse_quality_status"),
        )
        if not isinstance(parse_quality_status, str):
            parse_quality_status = parse_report.get("quality_status")
        return EpubIndexCandidate(
            source_item_id=source_item_id,
            article_count=int(candidate_detail.get("article_count", len(entries))),
            entries=tuple(entries),
            parse_quality_status=(
                parse_quality_status if isinstance(parse_quality_status, str) else None
            ),
            parse_report=parse_report,
        )

    def fake_entries_builder(provider, filename):
        return list(fake_candidate_builder(provider, filename).entries)

    async def fake_process_builder(filename):
        return fake_candidate_builder(FakeProvider(), filename)

    monkeypatch.setattr(reading_content_indexer, "EpubProvider", FakeProvider)
    monkeypatch.setattr(
        reading_content_indexer,
        "_build_epub_candidate_in_fresh_process",
        fake_process_builder,
        raising=False,
    )
    monkeypatch.setattr(
        reading_content_indexer,
        "build_epub_index_candidate",
        fake_candidate_builder,
        raising=False,
    )
    monkeypatch.setattr(
        reading_content_indexer,
        "build_epub_unit_index_entries",
        fake_entries_builder,
        raising=False,
    )


def patch_pdf_indexing(monkeypatch, calls, entries_by_filename):
    def fake_builder(item, filename):
        calls.append((item.item_id, filename))
        entries = []
        for source_entry in entries_by_filename[filename]:
            entry = dict(source_entry)
            detail = dict(entry.get("detail_json") or {})
            detail["pdf_unit_model_version"] = (
                reading_content_indexer.PDF_UNIT_MODEL_VERSION
            )
            if item.checksum:
                detail["document_revision"] = item.checksum
            if item.size_bytes is not None:
                detail["source_size_bytes"] = item.size_bytes
            source_mtime_ns = (item.detail_json or {}).get("source_mtime_ns")
            if isinstance(source_mtime_ns, int):
                detail["source_mtime_ns"] = source_mtime_ns
            entry["detail_json"] = detail
            entries.append(entry)
        return f"stable-{item.item_id}", entries

    async def fake_fresh_process_builder(item, filename):
        return fake_builder(item, filename)

    monkeypatch.setattr(
        reading_content_indexer,
        "_build_pdf_unit_index_entries",
        fake_builder,
        raising=False,
    )
    monkeypatch.setattr(
        reading_content_indexer,
        "_build_pdf_manifest_in_fresh_process",
        fake_fresh_process_builder,
        raising=False,
    )


def skip_builtin_reading_refresh(monkeypatch) -> None:
    async def fake_refresh(_db):
        return 0

    async def fake_access_backfill(artifact_keys, *, on_progress=None):
        del on_progress
        keys = set(artifact_keys)
        return reading_content_indexer.EpubAccessSidecarBackfillSummary(
            active=len(keys),
            existing=len(keys),
        )

    monkeypatch.setattr(
        reading_content_indexer,
        "refresh_builtin_reading_source_items",
        fake_refresh,
    )
    monkeypatch.setattr(
        reading_content_indexer,
        "backfill_missing_epub_access_sidecars",
        fake_access_backfill,
    )
