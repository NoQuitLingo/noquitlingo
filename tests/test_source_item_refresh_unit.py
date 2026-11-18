import asyncio
import hashlib
import logging
import threading
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.models.orm import (
    ContentProgress,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.reading.local_book_library import scan_local_book_library
from app.services.content import source_item_refresh
from app.services.content.subscription import source_subscription_service


def test_local_book_entry_includes_library_folder_metadata(tmp_path):
    root = tmp_path / "library" / "自建"
    book_path = root / "英语" / "book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub")
    [record] = scan_local_book_library(
        root,
        library_root_kind="folder",
        library_folder_prefix="自建",
    )

    entry = source_item_refresh._local_book_entry(record)

    detail = entry["detail_json"]
    assert detail["library_root_kind"] == "folder"
    assert detail["library_folder_key"] == "自建/英语"
    assert detail["library_rel_path"] == "自建/英语/book.epub"
    assert detail["original_parent_dirs"] == ["自建", "英语"]
    assert detail["detected_format"] == "epub"
    assert detail["detected_kind"] == "reading"
    assert detail["classification_origin"] == "extension"
    assert detail["classification_confidence"] == "high"
    assert "source_path" not in detail
    assert "source_root" not in detail
    assert "source_folder" not in detail


def test_local_book_entry_includes_primary_file_checksum(tmp_path):
    root = tmp_path / "library" / "books"
    book_path = root / "book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub-content")
    [record] = scan_local_book_library(root)

    entry = source_item_refresh._local_book_entry(record)

    assert entry["checksum"] == "sha256:" + hashlib.sha256(b"epub-content").hexdigest()


def test_local_book_entry_reuses_current_cover_metadata(
    tmp_path,
    monkeypatch,
):
    root = tmp_path / "library" / "books"
    book_path = root / "book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub-content")
    [record] = scan_local_book_library(root)
    cached_cover = {
        "version": "cached",
        "thumbnail_asset_key": "local-book/book/cached-thumb.webp",
        "large_asset_key": "local-book/book/cached-large.webp",
    }
    monkeypatch.setattr(
        source_item_refresh,
        "enrich_local_book_metadata",
        lambda *_args, **_kwargs: SimpleNamespace(
            cover_url="/cover",
            epub_filename="book.epub",
            metadata_status="ready",
            metadata_message=None,
        ),
    )
    monkeypatch.setattr(
        source_item_refresh,
        "prepare_local_book_cover",
        lambda _record, *, existing_metadata=None, detected_cover_url=None: (
            SimpleNamespace(
                cover_url=detected_cover_url,
                metadata=existing_metadata,
            )
        ),
    )

    entry = source_item_refresh._local_book_entry(
        record,
        existing_cover_metadata=cached_cover,
    )

    assert entry["detail_json"]["cover"] == cached_cover


def test_local_pdf_entry_is_native_reading_without_sentence_study(tmp_path):
    root = tmp_path / "library" / "books"
    book_path = root / "sample.pdf"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"%PDF-1.4\n")
    [record] = scan_local_book_library(root)

    entry = source_item_refresh._local_book_entry(record)

    assert entry["summary"] == "Local PDF resource"
    assert entry["mode_capabilities"]["reading"] == "native"
    assert entry["mode_capabilities"]["sentence_study"] == "unsupported"
    assert entry["detail_json"]["metadata_status"] == "ready"
    assert entry["detail_json"]["metadata_message"] is None
    assert entry["detail_json"]["filename"] == "sample.pdf"


def test_local_book_record_from_source_item_resolves_relative_library_path(
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    book_path = library / "自建" / "英语" / "book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub")
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(library=library),
    )
    item = SimpleNamespace(
        item_type="book",
        item_id="local-book",
        title="Book",
        size_bytes=None,
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "library_root_kind": "folder",
            "library_folder_key": "自建/英语",
            "library_rel_path": "自建/英语/book.epub",
            "original_parent_dirs": ["自建", "英语"],
        },
    )

    record = source_subscription_service._local_book_record_from_source_item(item)

    assert record.primary_path == book_path
    assert record.root == library / "自建"
    assert record.folder == library / "自建" / "英语"


def test_local_book_record_from_source_item_prefers_relative_path_over_legacy_absolute(
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    book_path = library / "自建" / "book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub")
    stale_path = tmp_path / "outside" / "book.epub"
    stale_path.parent.mkdir()
    stale_path.write_bytes(b"stale")
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(library=library),
    )
    item = SimpleNamespace(
        item_type="book",
        item_id="local-book",
        title="Book",
        size_bytes=None,
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "library_rel_path": "自建/book.epub",
            "source_path": str(stale_path),
            "source_root": str(stale_path.parent),
            "source_folder": str(stale_path.parent),
        },
    )

    record = source_subscription_service._local_book_record_from_source_item(item)

    assert record.primary_path == book_path
    assert record.root == library / "自建"
    assert record.folder == library / "自建"


def test_local_book_record_from_source_item_rejects_legacy_absolute_outside_library(
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    outside_path = tmp_path / "outside" / "book.epub"
    outside_path.parent.mkdir()
    outside_path.write_bytes(b"epub")
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(library=library),
    )
    item = SimpleNamespace(
        item_type="book",
        item_id="local-book",
        title="Book",
        size_bytes=None,
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "source_path": str(outside_path),
        },
    )

    with pytest.raises(ValueError, match="source path is missing"):
        source_subscription_service._local_book_record_from_source_item(item)


@pytest.mark.asyncio
async def test_refresh_reading_source_items_scans_user_library_folders(
    db_session,
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    local_books = library / "books"
    local_books.mkdir(parents=True)
    (local_books / "canonical.epub").write_bytes(b"canonical")
    user_book = library / "自建" / "英语" / "book.epub"
    user_book.parent.mkdir(parents=True)
    user_book.write_bytes(b"user")
    paths = SimpleNamespace(
        library=library,
        local_books=local_books,
        converted_epub_cache=tmp_path / "content" / "cache" / "converted-epub",
    )
    monkeypatch.setattr(source_item_refresh, "content_paths", paths)
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    changed, active_item_ids = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={},
        builtin_local_provider="builtin_local",
    )

    result = await db_session.execute(select(SourceItem).order_by(SourceItem.title))
    items = [
        await get_source_item_content(db_session, item.id)
        for item in result.scalars().all()
    ]
    assert changed == 2
    assert len(active_item_ids) == 2
    assert [item.title for item in items] == ["book", "canonical"]
    canonical_item = next(item for item in items if item.title == "canonical")
    assert canonical_item.detail_json["library_root_kind"] == "canonical"
    assert canonical_item.detail_json["library_rel_path"] == "books/canonical.epub"
    assert "source_path" not in canonical_item.detail_json
    assert "source_root" not in canonical_item.detail_json
    assert "source_folder" not in canonical_item.detail_json
    user_item = next(item for item in items if item.title == "book")
    assert user_item.detail_json["library_root_kind"] == "folder"
    assert user_item.detail_json["library_folder_key"] == "自建/英语"
    assert user_item.detail_json["library_rel_path"] == "自建/英语/book.epub"


@pytest.mark.asyncio
async def test_refresh_reading_source_items_hashes_without_blocking_event_loop(
    db_session,
    monkeypatch,
    tmp_path,
):
    book_path = tmp_path / "book.epub"
    book_path.write_bytes(b"epub-content")
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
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
                "size_bytes": book_path.stat().st_size,
                "detail_json": {
                    "local_book_id": "local-book",
                    "source_format": "epub",
                    "source_mtime_ns": book_path.stat().st_mtime_ns,
                },
                "_primary_path": str(book_path),
            }
        ],
    )
    checksum_started = threading.Event()
    release_checksum = threading.Event()
    loop_callback_ran = threading.Event()
    loop_was_blocked = threading.Event()

    def slow_checksum(_path):
        checksum_started.set()
        assert release_checksum.wait(timeout=2)
        return "sha256:slow"

    monkeypatch.setattr(source_item_refresh, "_path_checksum", slow_checksum)
    loop = asyncio.get_running_loop()

    def coordinate_events():
        assert checksum_started.wait(timeout=2)
        loop.call_soon_threadsafe(loop_callback_ran.set)
        if not loop_callback_ran.wait(timeout=1):
            loop_was_blocked.set()
        release_checksum.set()

    controller = threading.Thread(target=coordinate_events, daemon=True)
    controller.start()

    await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={},
        builtin_local_provider="builtin_local",
    )
    await asyncio.to_thread(controller.join, 2)

    assert loop_callback_ran.is_set()
    assert not loop_was_blocked.is_set()


@pytest.mark.asyncio
async def test_refresh_reading_source_items_heals_legacy_missing_size_once(
    db_session,
    monkeypatch,
    tmp_path,
):
    book_path = tmp_path / "book.epub"
    content = b"epub-content"
    book_path.write_bytes(content)
    checksum = "sha256:" + hashlib.sha256(content).hexdigest()
    mtime_ns = book_path.stat().st_mtime_ns
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    existing = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        size_bytes=None,
        checksum=checksum,
        status="active",
        capabilities_json={"reading": "native"},
        resources_json={"native": []},
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "source_mtime_ns": mtime_ns,
            "index_status": "indexed",
            "index_fingerprint": "preserve-me",
        },
    )
    db_session.add(existing)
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
                "size_bytes": len(content),
                "detail_json": {
                    "local_book_id": "local-book",
                    "source_format": "epub",
                    "source_mtime_ns": mtime_ns,
                },
                "_primary_path": str(book_path),
            }
        ],
    )
    checksum_calls = []
    original_checksum = source_item_refresh._path_checksum

    def count_checksum(path):
        checksum_calls.append(path)
        return original_checksum(path)

    monkeypatch.setattr(source_item_refresh, "_path_checksum", count_checksum)

    first_changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={"local-book": existing},
        builtin_local_provider="builtin_local",
    )
    second_changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={"local-book": existing},
        builtin_local_provider="builtin_local",
    )

    assert first_changed == 1
    assert second_changed == 0
    assert checksum_calls == [book_path]
    assert existing.size_bytes == len(content)
    assert existing.checksum == checksum
    assert existing.detail_json["index_status"] == "indexed"
    assert existing.detail_json["index_fingerprint"] == "preserve-me"


@pytest.mark.asyncio
async def test_refresh_reading_source_items_reuses_checksum_when_file_stat_unchanged(
    db_session,
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    local_books = library / "books"
    book_path = local_books / "local-book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub-content")
    paths = SimpleNamespace(
        library=library,
        local_books=local_books,
        converted_epub_cache=tmp_path / "content" / "cache" / "converted-epub",
    )
    monkeypatch.setattr(source_item_refresh, "content_paths", paths)
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={},
        builtin_local_provider="builtin_local",
    )
    assert changed == 1

    result = await db_session.execute(select(SourceItem))
    existing = await get_source_item_content(db_session, result.scalar_one().id)
    assert existing.checksum == "sha256:" + hashlib.sha256(b"epub-content").hexdigest()
    assert isinstance(existing.detail_json.get("source_mtime_ns"), int)

    def fail_checksum(_path):
        raise AssertionError("unchanged files should reuse the stored checksum")

    monkeypatch.setattr(source_item_refresh, "_path_checksum", fail_checksum)

    changed, active_item_ids = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={existing.item_id: existing},
        builtin_local_provider="builtin_local",
    )

    assert changed == 0
    assert active_item_ids == {existing.item_id}


def test_pdf_checksum_is_recomputed_even_when_size_and_mtime_match(tmp_path):
    pdf_path = tmp_path / "book.pdf"
    pdf_bytes = b"replacement"
    pdf_path.write_bytes(pdf_bytes)
    stat = pdf_path.stat()
    existing = SimpleNamespace(
        checksum="sha256:" + "a" * 64,
        size_bytes=stat.st_size,
        detail_json={"source_mtime_ns": stat.st_mtime_ns},
    )

    checksum = source_item_refresh._resolve_local_entry_checksum(
        {"_primary_path": str(pdf_path)},
        existing,
        detail={
            "source_format": "pdf",
            "source_mtime_ns": stat.st_mtime_ns,
        },
        size_bytes=stat.st_size,
    )

    assert checksum == "sha256:" + hashlib.sha256(pdf_bytes).hexdigest()


@pytest.mark.asyncio
async def test_refresh_reading_source_items_resets_progress_on_pdf_replacement(
    db_session,
    monkeypatch,
):
    previous_revision = "sha256:" + "a" * 64
    current_revision = "sha256:" + "b" * 64
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    existing = SourceItem(
        source_db_id=source.id,
        item_id="pdf-book",
        title="PDF Book",
        item_type="book",
        size_bytes=8,
        checksum=previous_revision,
        status="active",
        capabilities_json={"reading": "native"},
        resources_json={"native": []},
        detail_json={
            "local_book_id": "pdf-book",
            "source_format": "pdf",
            "filename": "pdf-book.pdf",
            "index_status": "indexed",
            "indexed_pdf_revision": previous_revision,
        },
    )
    db_session.add(existing)
    await db_session.flush()
    db_session.add(
        SourceItemUnit(
            source_item_id=existing.id,
            source_id="pdf:pdf-book:0",
            source_type="pdf",
            unit_index=0,
            title="PDF Book",
            progress_unit="page",
            progress_total=20,
            content_profile="fixed_layout",
            capabilities_json={},
            detail_json={"document_revision": previous_revision},
            status="active",
            indexed_generation=1,
        )
    )
    db_session.add_all(
        [
            ContentProgress(
                user_id="u1",
                source_type="pdf",
                source_id="pdf:pdf-book:0",
                document_revision=previous_revision,
                anchor_kind="page",
                anchor_index=12,
                is_completed=True,
            ),
            ContentProgress(
                user_id="legacy-user",
                source_type="pdf",
                source_id="pdf:pdf-book:0",
                document_revision=None,
                anchor_kind="page",
                anchor_index=4,
                is_completed=False,
            ),
        ]
    )
    await db_session.flush()
    monkeypatch.setattr(
        source_item_refresh,
        "_local_book_entries_for_builtin_library",
        lambda _existing_cover_metadata=None: [
            {
                "item_id": "pdf-book",
                "item_type": "book",
                "title": "PDF Book",
                "resources": {
                    "native": [
                        {
                            "checksum": current_revision,
                            "size_bytes": 8,
                        }
                    ]
                },
                "mode_capabilities": {"reading": "native"},
                "size_bytes": 8,
                "detail_json": {
                    "local_book_id": "pdf-book",
                    "source_format": "pdf",
                    "filename": "pdf-book.pdf",
                },
            }
        ],
    )

    changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={"pdf-book": existing},
        builtin_local_provider="builtin_local",
    )

    remaining_progress = (
        (await db_session.execute(select(ContentProgress))).scalars().all()
    )
    policy = existing.detail_json["pdf_replacement_policy"]
    assert changed == 1
    assert [row.user_id for row in remaining_progress] == ["legacy-user"]
    assert policy["policy"] == "reset_progress_v1"
    assert policy["previous_document_revision"] == previous_revision
    assert policy["document_revision"] == current_revision
    assert policy["progress_rows_reset"] == 1
    assert existing.detail_json["index_status"] == "discovered"


@pytest.mark.asyncio
async def test_managed_upload_starts_processing_and_ready_status_is_preserved(
    db_session,
):
    digest = "ab" + "c" * 62
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    entry = {
        "item_id": "managed-book",
        "item_type": "book",
        "title": "Managed Book",
        "resources": {"native": []},
        "mode_capabilities": {"reading": "native"},
        "size_bytes": 12,
        "checksum": f"sha256:{digest}",
        "detail_json": {
            "local_book_id": "managed-book",
            "source_format": "epub",
            "library_rel_path": (
                f"books/managed-uploads/{digest[:2]}/{digest}/content.epub"
            ),
            "ingest_origin": "user_upload",
            "upload_asset_sha256": digest,
        },
    }

    changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={},
        builtin_local_provider="builtin_local",
        prepared_items=[entry],
    )
    item = await get_source_item_content(
        db_session, await db_session.scalar(select(SourceItem.id))
    )

    assert changed == 1
    assert item is not None
    assert item.status == "processing"
    assert item.detail_json["ingest_origin"] == "user_upload"
    assert "owner_user_id" not in item.detail_json

    item.status = "active"
    await db_session.flush()
    changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={item.item_id: item},
        builtin_local_provider="builtin_local",
        prepared_items=[entry],
    )

    assert changed == 0
    assert item.status == "active"


@pytest.mark.asyncio
async def test_refresh_reading_source_items_prefers_native_resource_checksum(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    monkeypatch.setattr(
        source_item_refresh,
        "_local_book_entries_for_builtin_library",
        lambda _existing_cover_metadata=None: [
            {
                "item_id": "local-book",
                "item_type": "book",
                "title": "Local Book",
                "resources": {
                    "native": [
                        {
                            "checksum": "sha256:resource",
                            "size_bytes": 12,
                            "download_url": "/download/local-book",
                        }
                    ]
                },
                "mode_capabilities": {"reading": "native"},
                "checksum": "sha256:entry",
                "detail_json": {"local_book_id": "local-book"},
            }
        ],
    )

    changed, active_item_ids = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={},
        builtin_local_provider="builtin_local",
    )

    result = await db_session.execute(select(SourceItem))
    item = await get_source_item_content(db_session, result.scalar_one().id)
    assert changed == 1
    assert active_item_ids == {"local-book"}
    assert item.checksum == "sha256:resource"
    assert item.size_bytes == 12
    assert item.detail_json["source_checksum"] == "sha256:resource"
    assert item.detail_json["download_url"] == "/download/local-book"


@pytest.mark.asyncio
async def test_refresh_reading_source_items_coalesces_duplicate_item_ids(
    db_session,
    monkeypatch,
    caplog,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    monkeypatch.setattr(
        source_item_refresh,
        "_local_book_entries_for_builtin_library",
        lambda _existing_cover_metadata=None: [
            {
                "item_id": "local-book-same",
                "item_type": "book",
                "title": "First",
                "resources": {"native": []},
                "mode_capabilities": {"reading": "native"},
                "detail_json": {"library_rel_path": "A/book.epub"},
            },
            {
                "item_id": "local-book-same",
                "item_type": "book",
                "title": "Second",
                "resources": {"native": []},
                "mode_capabilities": {"reading": "native"},
                "detail_json": {"library_rel_path": "B/book.epub"},
            },
        ],
    )
    caplog.set_level(
        logging.INFO,
        logger="app.services.content.source_item_refresh",
    )

    changed, active_item_ids = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={},
        builtin_local_provider="builtin_local",
    )

    result = await db_session.execute(select(SourceItem))
    items = [
        await get_source_item_content(db_session, item.id)
        for item in result.scalars().all()
    ]
    assert changed == 2
    assert active_item_ids == {"local-book-same"}
    assert len(items) == 1
    assert items[0].title == "Second"
    assert items[0].detail_json["library_rel_path"] == "B/book.epub"
    assert (
        "Reading source refresh discovered local entries: source_id=builtin:reading:local items=2"
        in caplog.text
    )
    assert "Reading source refresh progress:" not in caplog.text
    assert (
        "Reading source refresh items summary: source_id=builtin:reading:local "
        "items=2 valid=2 created=1 updated=1 unchanged=0 skipped_invalid_item_id=0"
    ) in caplog.text


@pytest.mark.asyncio
async def test_refresh_reading_source_items_preserves_indexed_local_cache_when_source_unchanged(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    existing = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        size_bytes=None,
        checksum="sha256:same",
        status="active",
        capabilities_json={"reading": "native"},
        resources_json={"native": []},
        detail_json={
            "published_at": None,
            "author": None,
            "lang": None,
            "collection_id": None,
            "is_latest": False,
            "book_id": None,
            "filename": None,
            "local_book_id": "local-book",
            "source_format": "epub",
            "library_rel_path": "books/local-book.epub",
            "epub_filename": "local-cache/local-book.epub",
            "indexed_epub_book_id": "stable-local-book",
            "epub_unit_model_version": 6,
            "epub_artifact_schema_version": 2,
            "epub_parser_schema_version": 2,
            "epub_document_schema_version": 2,
            "epub_index_schema_version": 3,
            "index_status": "indexed",
            "index_fingerprint": "current-fingerprint",
            "indexed_units": 3,
            "epub_word_count_model_version": 1,
            "epub_unit_aliases": {"schema_version": 1, "aliases": {}},
            "epub_unit_reference_migration": {"migrated_progress": 1},
            "epub_parse_quality_status": "ok",
            "epub_parse_report_id": "a" * 32,
            "epub_parse_warning_count": 0,
            "epub_artifact_candidate": {"status": "failed"},
            "epub_artifact_activation": {"result": "activated"},
        },
    )
    db_session.add(existing)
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

    changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={"local-book": existing},
        builtin_local_provider="builtin_local",
    )

    assert changed == 1
    assert existing.size_bytes == 12
    assert existing.detail_json["index_status"] == "indexed"
    assert existing.detail_json["epub_filename"] == "local-cache/local-book.epub"
    assert existing.detail_json["indexed_epub_book_id"] == "stable-local-book"
    assert existing.detail_json["epub_unit_model_version"] == 6
    assert existing.detail_json["epub_artifact_schema_version"] == 2
    assert existing.detail_json["epub_parser_schema_version"] == 2
    assert existing.detail_json["epub_document_schema_version"] == 2
    assert existing.detail_json["epub_index_schema_version"] == 3
    assert existing.detail_json["epub_word_count_model_version"] == 1
    assert existing.detail_json["epub_unit_aliases"] == {
        "schema_version": 1,
        "aliases": {},
    }
    assert existing.detail_json["epub_unit_reference_migration"] == {
        "migrated_progress": 1
    }
    assert existing.detail_json["epub_parse_quality_status"] == "ok"
    assert existing.detail_json["epub_parse_report_id"] == "a" * 32
    assert existing.detail_json["epub_parse_warning_count"] == 0
    assert existing.detail_json["epub_artifact_candidate"] == {"status": "failed"}
    assert existing.detail_json["epub_artifact_activation"] == {"result": "activated"}


@pytest.mark.asyncio
async def test_refresh_reading_source_items_preserves_index_when_adding_relative_path_for_legacy_local_book(
    db_session,
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    book_path = library / "books" / "local-book.epub"
    book_path.parent.mkdir(parents=True)
    book_path.write_bytes(b"epub")
    monkeypatch.setattr(
        source_item_refresh,
        "content_paths",
        SimpleNamespace(library=library),
    )
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    existing = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        size_bytes=None,
        checksum="sha256:same",
        status="active",
        capabilities_json={"reading": "native"},
        resources_json={"native": []},
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "source_path": str(book_path),
            "source_root": str(library / "books"),
            "source_folder": str(book_path.parent),
            "epub_filename": "local-cache/local-book.epub",
            "index_status": "indexed",
            "index_fingerprint": "current-fingerprint",
            "indexed_units": 3,
        },
    )
    db_session.add(existing)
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
                "size_bytes": 4,
                "checksum": "sha256:same",
                "detail_json": {
                    "local_book_id": "local-book",
                    "source_format": "epub",
                    "library_rel_path": "books/local-book.epub",
                },
            }
        ],
    )

    changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={"local-book": existing},
        builtin_local_provider="builtin_local",
    )

    assert changed == 1
    assert existing.detail_json["library_rel_path"] == "books/local-book.epub"
    assert existing.detail_json["index_status"] == "indexed"
    assert existing.detail_json["epub_filename"] == "local-cache/local-book.epub"
    assert existing.detail_json["index_fingerprint"] == "current-fingerprint"
    assert "source_path" not in existing.detail_json
    assert "source_root" not in existing.detail_json
    assert "source_folder" not in existing.detail_json


@pytest.mark.asyncio
async def test_refresh_reading_source_items_clears_stale_index_when_local_source_changes(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    existing = SourceItem(
        source_db_id=source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        size_bytes=12,
        checksum="sha256:old",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "local_book_id": "local-book",
            "source_format": "epub",
            "library_rel_path": "books/local-book.epub",
            "epub_filename": "local-cache/local-book.epub",
            "index_status": "indexed",
            "index_fingerprint": "old-fingerprint",
            "indexed_units": 3,
            "epub_word_count_model_version": 1,
            "epub_index_schema_version": 2,
            "epub_unit_aliases": {"schema_version": 1, "aliases": {}},
            "epub_unit_reference_migration": {"migrated_progress": 1},
        },
    )
    db_session.add(existing)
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
                "checksum": "sha256:new",
                "detail_json": {
                    "local_book_id": "local-book",
                    "source_format": "epub",
                    "library_rel_path": "books/local-book.epub",
                },
            }
        ],
    )

    changed, _ = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={"local-book": existing},
        builtin_local_provider="builtin_local",
    )

    assert changed == 1
    assert existing.checksum == "sha256:new"
    assert existing.detail_json["index_status"] == "discovered"
    assert "index_fingerprint" not in existing.detail_json
    assert "indexed_units" not in existing.detail_json
    assert "epub_word_count_model_version" not in existing.detail_json
    assert "epub_index_schema_version" not in existing.detail_json
    assert "epub_unit_aliases" not in existing.detail_json
    assert "epub_unit_reference_migration" not in existing.detail_json
    assert "epub_filename" not in existing.detail_json


@pytest.mark.asyncio
async def test_refresh_audiobook_source_items_persists_mirror_identity(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:audiobook:local",
        source_type="audiobook",
        title="Audiobook Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    provider = source_item_refresh.AudiobookProvider()
    monkeypatch.setattr(
        provider,
        "list_audiobooks",
        lambda: [
            {
                "id": "mirror-book",
                "title": "Mirror Book",
                "canonical_id": "urn:uuid:mirror-book",
                "track_count": 3,
            }
        ],
    )
    monkeypatch.setattr(
        source_item_refresh.content_service,
        "get_provider",
        lambda _source_type: provider,
    )

    changed, active_item_ids = await source_item_refresh.refresh_audiobook_source_items(
        db=db_session,
        source=source,
        existing_items={},
        builtin_local_provider="builtin_local",
    )

    await db_session.flush()
    item = await get_source_item_content(
        db_session, await db_session.scalar(select(SourceItem.id))
    )
    assert changed == 1
    assert active_item_ids == {"mirror-book"}
    assert item.detail_json["canonical_id"] == "urn:uuid:mirror-book"
    assert item.detail_json["track_count"] == 3


@pytest.mark.asyncio
async def test_scanner_refresh_clears_legacy_owner_from_instance_book(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    existing = SourceItem(
        source_db_id=source.id,
        item_id="shared-book",
        title="Shared Book",
        item_type="book",
        status="active",
        size_bytes=4,
        checksum="sha256:book",
        capabilities_json={"reading": "native"},
        detail_json={
            "local_book_id": "shared-book",
            "owner_user_id": "legacy-owner",
            "source_format": "epub",
        },
        resources_json={},
    )
    db_session.add(existing)
    await db_session.flush()
    monkeypatch.setattr(
        source_item_refresh,
        "_local_book_entries_for_builtin_library",
        lambda _existing_cover_metadata=None: [
            {
                "item_id": "shared-book",
                "item_type": "book",
                "title": "Shared Book",
                "resources": {"native": []},
                "mode_capabilities": {"reading": "native"},
                "size_bytes": 4,
                "checksum": "sha256:book",
                "detail_json": {
                    "local_book_id": "shared-book",
                    "source_format": "epub",
                },
            }
        ],
    )

    changed, active_ids = await source_item_refresh.refresh_reading_source_items(
        db=db_session,
        source=source,
        existing_items={"shared-book": existing},
        builtin_local_provider="builtin_local",
    )

    assert changed == 1
    assert active_ids == {"shared-book"}
    assert "owner_user_id" not in existing.detail_json


@pytest.mark.asyncio
async def test_builtin_reading_refresh_releases_db_before_file_collection(
    db_session,
    monkeypatch,
):
    observed_transaction_states = []

    def _collect(_existing_cover_metadata):
        observed_transaction_states.append(db_session.in_transaction())
        return []

    monkeypatch.setattr(
        source_subscription_service.refresh_ops,
        "collect_reading_source_items_for_refresh",
        _collect,
    )

    changed = await source_subscription_service.refresh_builtin_local_source_items(
        db_session,
        source_subscription_service.BUILTIN_READING_SOURCE_ID,
    )

    assert changed == 0
    assert observed_transaction_states == [False]


@pytest.mark.asyncio
async def test_scanner_refresh_does_not_deactivate_private_plain_text(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    private_text = SourceItem(
        source_db_id=source.id,
        item_id="private-notes",
        title="Private Notes",
        item_type="book",
        status="active",
        detail_json={
            "owner_user_id": "owner-user",
            "source_format": "plain_text",
        },
    )
    db_session.add(private_text)
    await db_session.flush()

    async def _empty_refresh(**_kwargs):
        return 0, set()

    monkeypatch.setattr(
        source_subscription_service.refresh_ops,
        "refresh_reading_source_items",
        _empty_refresh,
    )

    changed = await source_subscription_service._refresh_source_items_for_source(
        db_session,
        source,
    )
    await db_session.refresh(private_text)

    assert changed == 0
    assert private_text.status == "active"
