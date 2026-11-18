from datetime import UTC, datetime

import pytest

from app.api.routers.content_interfaces import content_catalog
from app.models.content.library_entry_orm import LibraryEntry
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core import continue_items_service
from app.services.content.subscription import source_summary_service
from app.services.content.reading import visual_reading_library_service
from app.services.content_providers import audiobook_provider, epub_provider
from app.services.content_providers.comic import provider as comic_provider


class _CapturedResult:
    def mappings(self):
        return []

    def scalars(self):
        return self

    def all(self):
        return []


class _StatementCaptureDb:
    def __init__(self):
        self.statements = []

    async def execute(self, statement):
        self.statements.append(statement)
        return _CapturedResult()


def _selects_full_detail_json(statement) -> bool:
    detail_json_column = SourceItem.__table__.c.detail_json
    return any(
        selected.compare(detail_json_column) for selected in statement.selected_columns
    )


def _provider_boom(*_args, **_kwargs):
    raise AssertionError("provider scan must not run in nav request path")


def _patch_provider_scans(monkeypatch):
    monkeypatch.setattr(epub_provider.EpubProvider, "list_books", _provider_boom)
    monkeypatch.setattr(epub_provider.EpubProvider, "get_articles", _provider_boom)
    monkeypatch.setattr(comic_provider.ComicProvider, "list_books", _provider_boom)
    monkeypatch.setattr(comic_provider.ComicProvider, "get_units", _provider_boom)
    monkeypatch.setattr(
        audiobook_provider.AudiobookProvider,
        "list_audiobooks",
        _provider_boom,
    )
    monkeypatch.setattr(
        visual_reading_library_service,
        "build_visual_reading_catalog",
        _provider_boom,
    )


async def _seed_nav_index(db_session, user_id: str):
    comic_revision = "sha256:" + "a" * 64
    reading_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    visual_source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Local Comic Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    audiobook_source = ContentSource(
        source_id="builtin:audiobook:local",
        source_type="audiobook",
        title="Audiobook Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add_all([reading_source, visual_source, audiobook_source])
    await db_session.flush()
    reading_item = SourceItem(
        source_db_id=reading_source.id,
        item_id="book.epub",
        title="Indexed Book",
        item_type="book",
        status="active",
        cover_url="/book.jpg",
        detail_json={
            "indexed_epub_book_id": "book",
            "local_book_id": "book.epub",
            "source_format": "epub",
        },
    )
    comic_item = SourceItem(
        source_db_id=visual_source.id,
        item_id="comic-id",
        title="Indexed Comic",
        item_type="comic_book",
        status="active",
        cover_url="/comic.jpg",
        detail_json={
            "format": "cbz",
            "page_count": 10,
            "document_revision": comic_revision,
        },
    )
    audiobook_item = SourceItem(
        source_db_id=audiobook_source.id,
        item_id="audio-book",
        title="Indexed Audio",
        item_type="audiobook_book",
        status="active",
        cover_url="/audio.jpg",
    )
    db_session.add_all([reading_item, comic_item, audiobook_item])
    await db_session.flush()
    db_session.add_all(
        [
            LibraryEntry(user_id=user_id, source_item_id=item.id)
            for item in (reading_item, comic_item, audiobook_item)
        ]
    )
    db_session.add_all(
        [
            SourceItemUnit(
                source_item_id=reading_item.id,
                source_id="epub:book:0",
                source_type="epub",
                unit_index=0,
                title="Indexed Chapter",
                progress_unit="sentence",
                progress_total=5,
                content_profile="prose",
                status="active",
                detail_json={"sentence_count": 5},
            ),
            SourceItemUnit(
                source_item_id=comic_item.id,
                source_id="comic:comic-id:0",
                source_type="comic",
                unit_index=0,
                title="Indexed Comic",
                progress_unit="page",
                progress_total=10,
                status="active",
                detail_json={"document_revision": comic_revision},
            ),
            SourceItemUnit(
                source_item_id=audiobook_item.id,
                source_id="audiobook:audio-book:0",
                source_type="audiobook",
                unit_index=0,
                title="Track 1",
                progress_unit="time",
                progress_total=120,
                status="active",
            ),
        ]
    )
    db_session.add_all(
        [
            ContentProgress(
                user_id=user_id,
                source_type="epub",
                source_id="epub:book:0",
                anchor_kind="sentence",
                anchor_index=1,
                updated_at=datetime(2026, 5, 5, 9, 30, tzinfo=UTC),
            ),
            ContentProgress(
                user_id=user_id,
                source_type="comic",
                source_id="comic:comic-id:0",
                document_revision=comic_revision,
                anchor_kind="page",
                anchor_index=2,
                updated_at=datetime(2026, 5, 5, 9, 31, tzinfo=UTC),
            ),
            ContentProgressCursor(
                user_id=user_id,
                source_type="audiobook",
                content_id="audio-book",
                track_index=0,
                position_seconds=30,
                duration_seconds=120,
                is_finished=False,
                last_mode="timeline",
            ),
        ]
    )
    await db_session.commit()


@pytest.mark.asyncio
async def test_continue_request_path_does_not_scan_providers(db_session, monkeypatch):
    user_id = "nav_no_scan_continue"
    await _seed_nav_index(db_session, user_id)
    _patch_provider_scans(monkeypatch)

    items = await continue_items_service.build_continue_items(db_session, user_id)

    source_types = {item["source_type"] for item in items}
    assert {"epub", "comic", "audiobook"}.issubset(source_types)


@pytest.mark.asyncio
async def test_source_summary_request_path_does_not_scan_providers(
    db_session, monkeypatch
):
    user_id = "nav_no_scan_summary"
    await _seed_nav_index(db_session, user_id)
    _patch_provider_scans(monkeypatch)

    response = await source_summary_service._build_content_source_summary(
        db_session,
        user_id=user_id,
    )

    assert response.collections["reading"].count == 1
    assert response.collections["visual-reading"].count == 1
    assert response.collections["audiobook"].count == 1


@pytest.mark.asyncio
async def test_source_summary_queries_do_not_select_full_detail_json():
    count_db = _StatementCaptureDb()
    await source_summary_service._summary_source_item_rows(count_db, [1], user_id="u1")

    preview_db = _StatementCaptureDb()
    await source_summary_service._preview_source_items_by_id(
        preview_db, [1], user_id="u1"
    )

    assert "library_entries" in str(count_db.statements[0])
    assert "library_entries" in str(preview_db.statements[0])
    assert not _selects_full_detail_json(count_db.statements[0])
    assert not _selects_full_detail_json(preview_db.statements[0])


@pytest.mark.asyncio
async def test_catalog_and_units_request_paths_do_not_scan_providers(
    db_session, monkeypatch
):
    user_id = "nav_no_scan_catalog"
    await _seed_nav_index(db_session, user_id)
    _patch_provider_scans(monkeypatch)

    epub_catalog = await content_catalog.get_content_catalog(
        "epub",
        user_id=user_id,
        db=db_session,
    )
    comic_catalog = await content_catalog.get_content_catalog(
        "comic",
        user_id=user_id,
        db=db_session,
    )
    epub_units = await content_catalog.get_content_units(
        "epub",
        "book.epub",
        user_id=user_id,
        db=db_session,
    )
    comic_units = await content_catalog.get_content_units(
        "comic",
        "comic-id",
        user_id=user_id,
        db=db_session,
    )

    assert epub_catalog["items"][0]["title"] == "Indexed Book"
    assert comic_catalog["items"][0]["title"] == "Indexed Comic"
    assert epub_units["units"][0]["source_id"] == "epub:book:0"
    assert comic_units["units"][0]["source_id"] == "comic:comic-id:0"
