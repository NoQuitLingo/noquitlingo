from io import BytesIO
from zipfile import ZipFile

import pytest
from app.services.content.core.content_payloads import (
    source_item_content_options,
)
from PIL import Image
from sqlalchemy import func, select

from app.models.orm import ContentSource, LibraryEntry, SourceItem, SourceItemUnit
from app.services.content.comic import comic_content_indexer, comic_cover_service
from app.services.content.comic.comic_content_indexer import (
    index_comic_content,
    scan_comic_content,
)
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.subscription import source_summary_service
from app.services.content_providers.comic import library_repository
from app.services.content_providers.comic.manifest_cache import comic_manifest_cache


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


def _write_image_page_epub(path) -> None:
    image_output = BytesIO()
    Image.new("RGB", (120, 180), "navy").save(image_output, format="JPEG")
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w") as epub:
        epub.writestr(
            "META-INF/container.xml",
            """
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" /></rootfiles>
</container>
""".strip(),
        )
        epub.writestr(
            "EPUB/package.opf",
            """
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Indexed Image Pages</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="page1" href="text/page1.xhtml" media-type="application/xhtml+xml" />
    <item id="image1" href="images/page1.jpg" media-type="image/jpeg" />
  </manifest>
  <spine><itemref idref="page1" /></spine>
</package>
""".strip(),
        )
        epub.writestr(
            "EPUB/text/page1.xhtml",
            '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/page1.jpg" /></body></html>',
        )
        epub.writestr("EPUB/images/page1.jpg", image_output.getvalue())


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

    stats = await index_comic_content(
        db_session, generation=1, books=await scan_comic_content()
    )

    source = await db_session.scalar(
        select(ContentSource).where(
            ContentSource.source_id == "builtin:visual-reading:local"
        )
    )
    item = await db_session.scalar(
        select(SourceItem).options(source_item_content_options())
    )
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
async def test_real_image_page_epub_indexes_only_into_visual_reading(
    db_session, monkeypatch, tmp_path
):
    content_paths = ContentResourcePaths.from_root(tmp_path / "content")
    _write_image_page_epub(content_paths.local_comics / "image-pages.epub")
    comic_manifest_cache.clear()
    monkeypatch.setattr(library_repository, "content_paths", content_paths)
    monkeypatch.setattr(comic_cover_service, "content_paths", content_paths)

    stats = await index_comic_content(
        db_session, generation=1, books=await scan_comic_content()
    )
    unassigned = await source_summary_service._build_content_source_summary(
        db_session, user_id="reader", collection="visual-reading"
    )
    assert unassigned.collections["visual-reading"].count == 0
    item_id = await db_session.scalar(select(SourceItem.id))
    db_session.add(LibraryEntry(user_id="reader", source_item_id=item_id))
    await db_session.flush()
    visual_summary = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="reader",
        preview_limit=10,
        collection="visual-reading",
    )
    reading_summary = await source_summary_service._build_content_source_summary(
        db_session,
        user_id="reader",
        preview_limit=10,
        collection="reading",
    )

    assert stats["indexed_items"] == 1
    assert stats["indexed_units"] == 1
    assert visual_summary.collections["visual-reading"].count == 1
    preview = visual_summary.collections["visual-reading"].previews[0]
    assert preview.source_type == "comic"
    assert preview.title == "Indexed Image Pages"
    assert preview.subtitle == "EPUB"
    assert reading_summary.collections["reading"].count == 0
    assert reading_summary.collections["reading"].previews == []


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

    stats = await index_comic_content(
        db_session, generation=1, books=await scan_comic_content()
    )

    item = await db_session.scalar(
        select(SourceItem).options(source_item_content_options())
    )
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

    await index_comic_content(
        db_session, generation=1, books=await scan_comic_content()
    )
    books[0]["title"] = "Comic Updated"
    books[0]["page_count"] = 5
    await index_comic_content(
        db_session, generation=2, books=await scan_comic_content()
    )

    item_count = await db_session.scalar(select(func.count(SourceItem.id)))
    unit_count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    item = await db_session.scalar(
        select(SourceItem).options(source_item_content_options())
    )
    unit = await db_session.scalar(select(SourceItemUnit))
    assert item_count == 1
    assert unit_count == 1
    assert item.title == "Comic Updated"
    assert unit.progress_total == 5
    assert unit.indexed_generation == 2
