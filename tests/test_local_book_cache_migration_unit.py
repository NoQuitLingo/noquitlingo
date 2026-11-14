import pytest

from app.models.orm import ContentSource, SourceItem
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_filename,
    build_local_book_cache_path,
    legacy_local_book_cache_path,
)
from app.services.content.reading.local_book_cache_migration import (
    migrate_local_book_cache_names,
)
from app.services.content.reading.local_book_library import scan_local_book_library


@pytest.mark.asyncio
async def test_migration_renames_legacy_cache_and_updates_local_book_db_reference(
    db_session, tmp_path
):
    library_root = tmp_path / "library" / "books"
    mobi_path = library_root / "The Design" / "The Design of Everyday Things.mobi"
    mobi_path.parent.mkdir(parents=True, exist_ok=True)
    mobi_path.write_bytes(b"mobi")
    [record] = scan_local_book_library(library_root)
    cache_dir = tmp_path / "cache" / "converted-epub"
    cache_dir.mkdir(parents=True)
    legacy_epub = legacy_local_book_cache_path(record, cache_dir)
    legacy_log = legacy_epub.with_suffix(".log")
    legacy_epub.write_bytes(b"legacy-epub")
    legacy_log.write_text("legacy-log", encoding="utf-8")

    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id=record.id,
        title=record.title,
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "local_book_id": record.id,
            "source_format": "mobi",
            "source_path": str(mobi_path),
            "epub_filename": f"local-cache/{record.id}.epub",
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.commit()

    result = await migrate_local_book_cache_names(
        db_session,
        local_books_root=library_root,
        converted_epub_dir=cache_dir,
    )

    new_epub = build_local_book_cache_path(record, cache_dir)
    assert result.renamed_files == 1
    assert result.updated_items == 1
    assert not legacy_epub.exists()
    assert not legacy_log.exists()
    assert new_epub.read_bytes() == b"legacy-epub"
    assert new_epub.with_suffix(".log").read_text(encoding="utf-8") == "legacy-log"

    refreshed = await get_source_item_content(db_session, item.id)
    assert refreshed is not None
    assert refreshed.detail_json["epub_filename"] == build_local_book_cache_filename(
        record
    )


@pytest.mark.asyncio
async def test_migration_is_idempotent_when_new_cache_name_already_exists(
    db_session, tmp_path
):
    library_root = tmp_path / "library" / "books"
    mobi_path = library_root / "Book" / "Readable Book.mobi"
    mobi_path.parent.mkdir(parents=True, exist_ok=True)
    mobi_path.write_bytes(b"mobi")
    [record] = scan_local_book_library(library_root)
    cache_dir = tmp_path / "cache" / "converted-epub"
    new_epub = build_local_book_cache_path(record, cache_dir)
    new_epub.parent.mkdir(parents=True)
    new_epub.write_bytes(b"new-cache")

    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id=record.id,
            title=record.title,
            item_type="book",
            status="active",
            capabilities_json={"reading": "native"},
            detail_json={
                "local_book_id": record.id,
                "source_format": "mobi",
                "source_path": str(mobi_path),
                "epub_filename": build_local_book_cache_filename(record),
            },
            resources_json={},
        )
    )
    await db_session.commit()

    result = await migrate_local_book_cache_names(
        db_session,
        local_books_root=library_root,
        converted_epub_dir=cache_dir,
    )

    assert result.renamed_files == 0
    assert result.updated_items == 0
    assert new_epub.read_bytes() == b"new-cache"


@pytest.mark.asyncio
async def test_migration_renames_existing_non_current_cache_reference(
    db_session, tmp_path
):
    library_root = tmp_path / "library" / "books"
    mobi_path = library_root / "Book" / "Readable Book.mobi"
    mobi_path.parent.mkdir(parents=True, exist_ok=True)
    mobi_path.write_bytes(b"mobi")
    [record] = scan_local_book_library(library_root)
    cache_dir = tmp_path / "cache" / "converted-epub"
    cache_dir.mkdir(parents=True)
    stale_filename = f"local-cache/stale-{record.id}.epub"
    stale_path = cache_dir / f"stale-{record.id}.epub"
    stale_path.write_bytes(b"stale-cache")

    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=record.id,
        title=record.title,
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "local_book_id": record.id,
            "source_format": "mobi",
            "source_path": str(mobi_path),
            "epub_filename": stale_filename,
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.commit()

    result = await migrate_local_book_cache_names(
        db_session,
        local_books_root=library_root,
        converted_epub_dir=cache_dir,
    )

    new_path = build_local_book_cache_path(record, cache_dir)
    assert result.renamed_files == 1
    assert result.updated_items == 1
    assert not stale_path.exists()
    assert new_path.read_bytes() == b"stale-cache"
    refreshed = await get_source_item_content(db_session, item.id)
    assert refreshed is not None
    assert refreshed.detail_json["epub_filename"] == build_local_book_cache_filename(
        record
    )
