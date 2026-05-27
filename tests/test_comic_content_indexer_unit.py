import pytest
from sqlalchemy import func, select

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.comic import comic_content_indexer
from app.services.content.comic.comic_content_indexer import index_comic_content


class FakeComicProvider:
    def __init__(self, books):
        self._books = books

    def list_books(self):
        return list(self._books)


def _patch_provider(monkeypatch, books):
    monkeypatch.setattr(
        comic_content_indexer,
        "ComicProvider",
        lambda: FakeComicProvider(books),
    )


@pytest.mark.asyncio
async def test_index_comic_content_creates_source_items_and_page_units(
    db_session, monkeypatch
):
    _patch_provider(
        monkeypatch,
        [
            {
                "id": "comic-id",
                "filename": "comic.cbz",
                "title": "Comic",
                "format": "cbz",
                "page_count": 4,
                "cover_asset_path": "pages/0",
                "thumbnail_url": "/api/content/asset?source_id=comic:comic-id:0&path=cover-thumb&v=v1",
                "cover": {
                    "thumbnail_asset_key": "comic/comic-id/v1-thumb.webp",
                    "version": "v1",
                    "thumbnail_mime": "image/webp",
                },
                "metadata": {"author": "A"},
            }
        ],
    )

    stats = await index_comic_content(db_session, generation=1)

    source = await db_session.scalar(
        select(ContentSource).where(ContentSource.source_id == "builtin:visual-reading:local")
    )
    item = await db_session.scalar(select(SourceItem))
    unit = await db_session.scalar(select(SourceItemUnit))
    assert stats["indexed_items"] == 1
    assert stats["indexed_units"] == 1
    assert source is not None
    assert source.source_type == "visual-reading"
    assert item.item_id == "comic-id"
    assert item.detail_json["filename"] == "comic.cbz"
    assert item.detail_json["cover"]["version"] == "v1"
    assert item.cover_url.endswith("path=cover-thumb&v=v1")
    assert item.detail_json["index_status"] == "indexed"
    assert unit.source_id == "comic:comic-id:0"
    assert unit.progress_unit == "page"
    assert unit.progress_total == 4


@pytest.mark.asyncio
async def test_index_comic_content_records_unreadable_archives_without_unit(
    db_session, monkeypatch
):
    _patch_provider(
        monkeypatch,
        [
            {
                "id": "bad-comic",
                "filename": "bad.cbz",
                "title": "Bad Comic",
                "format": "cbz",
                "page_count": 0,
                "metadata": {"error": "Not a valid zip/cbz archive"},
            }
        ],
    )

    stats = await index_comic_content(db_session, generation=1)

    item = await db_session.scalar(select(SourceItem))
    unit_count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    assert stats["indexed_items"] == 1
    assert stats["indexed_units"] == 0
    assert unit_count == 0
    assert item.status == "active"
    assert item.detail_json["index_status"] == "unreadable"
    assert item.detail_json["problem_reason"] == "unreadable_archive"


@pytest.mark.asyncio
async def test_index_comic_content_rerun_is_idempotent(db_session, monkeypatch):
    books = [
        {
            "id": "comic-id",
            "filename": "comic.cbz",
            "title": "Comic",
            "format": "cbz",
            "page_count": 4,
            "cover_asset_path": "pages/0",
            "thumbnail_url": "/thumb.jpg",
            "metadata": {},
        }
    ]
    _patch_provider(monkeypatch, books)

    await index_comic_content(db_session, generation=1)
    books[0]["title"] = "Comic Updated"
    books[0]["page_count"] = 5
    await index_comic_content(db_session, generation=2)

    item_count = await db_session.scalar(select(func.count(SourceItem.id)))
    unit_count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    item = await db_session.scalar(select(SourceItem))
    unit = await db_session.scalar(select(SourceItemUnit))
    assert item_count == 1
    assert unit_count == 1
    assert item.title == "Comic Updated"
    assert unit.progress_total == 5
    assert unit.indexed_generation == 2
