from io import BytesIO
from zipfile import ZipFile

from PIL import Image

from app.services.content.comic import comic_cover_service
from app.services.content_providers.comic.archive_tool import ResolvedArchiveTool
from app.services.content_providers.comic.library_repository import (
    SUPPORTED_COMIC_ARCHIVE_EXTENSIONS,
    ComicLibraryRepository,
)
from app.services.content_providers.comic.manifest import build_comic_manifest_from_pages
from app.services.content_providers.comic.types import ComicPageEntry
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def _jpeg_bytes(color: str = "orange") -> bytes:
    output = BytesIO()
    Image.new("RGB", (720, 1080), color).save(output, format="JPEG")
    return output.getvalue()


def _write_epub_comic_fixture(path, image_data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w") as zf:
        zf.writestr(
            "META-INF/container.xml",
            """
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml" /></rootfiles>
</container>
""".strip(),
        )
        zf.writestr(
            "EPUB/package.opf",
            """
<package version="3.0" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>EPUB Comic</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
  </metadata>
  <manifest>
    <item id="page1" href="text/page1.xhtml" media-type="application/xhtml+xml" />
    <item id="img1" href="images/cover.jpg" media-type="image/jpeg" />
  </manifest>
  <spine><itemref idref="page1" /></spine>
</package>
""".strip(),
        )
        zf.writestr(
            "EPUB/text/page1.xhtml",
            '<html xmlns="http://www.w3.org/1999/xhtml"><body><img src="../images/cover.jpg" /></body></html>',
        )
        zf.writestr("EPUB/images/cover.jpg", image_data)


def test_list_books_reads_main_and_local_roots(tmp_path):
    main = tmp_path / "main"
    local = tmp_path / "local"
    write_comic_zip_fixture(main / "downloaded.cbz", {"1.jpg": b"one"})
    write_comic_zip_fixture(local / "local-book.zip", {"1.jpg": b"one"})

    repo = ComicLibraryRepository(main_dir=main, local_dir=local)

    books = repo.list_books()

    assert [book["filename"] for book in books] == ["downloaded.cbz", "local/local-book.zip"]
    assert all(book["id"] for book in books)
    assert books[0]["page_count"] == 1


def test_list_books_uses_cached_cover_thumbnail_url(monkeypatch, tmp_path):
    monkeypatch.setattr(
        comic_cover_service,
        "content_paths",
        type("Paths", (), {"cover_cache": tmp_path / "cache" / "covers"})(),
    )
    main = tmp_path / "main"
    write_comic_zip_fixture(main / "comic.cbz", {"cover.jpg": _jpeg_bytes()})
    repo = ComicLibraryRepository(main_dir=main, local_dir=tmp_path / "local")

    [book] = repo.list_books()

    assert book["thumbnail_url"] == (
        f"/api/content/asset?source_id=comic:{book['id']}:0"
        f"&path=cover-thumb&v={book['cover']['version']}"
    )
    assert book["cover"]["thumbnail_asset_key"].startswith("comic/")
    assert (comic_cover_service.content_paths.cover_cache / book["cover"]["thumbnail_asset_key"]).is_file()


def test_list_books_uses_cached_cbr_cover_thumbnail_url(monkeypatch, tmp_path):
    monkeypatch.setattr(
        comic_cover_service,
        "content_paths",
        type("Paths", (), {"cover_cache": tmp_path / "cache" / "covers"})(),
    )
    main = tmp_path / "main"
    main.mkdir()
    (main / "book.cbr").write_bytes(b"rar")
    monkeypatch.setattr(
        "app.services.content_providers.comic.archive_tool.resolve_archive_tool",
        lambda config: ResolvedArchiveTool("7z", "explicit", "7z"),
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.resolve_archive_tool",
        lambda config: ResolvedArchiveTool("7z", "explicit", "7z"),
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.list_rar_pages",
        lambda *args, **kwargs: [
            ComicPageEntry(0, "001.jpg", "pages/0", "image/jpeg", 10),
        ],
    )
    monkeypatch.setattr(
        "app.services.content.comic.comic_cover_service.read_rar_page_bytes",
        lambda *args, **kwargs: (_jpeg_bytes(), "image/jpeg"),
    )
    repo = ComicLibraryRepository(main_dir=main, local_dir=tmp_path / "local")

    [book] = repo.list_books()

    assert book["thumbnail_url"] == (
        f"/api/content/asset?source_id=comic:{book['id']}:0"
        f"&path=cover-thumb&v={book['cover']['version']}"
    )
    assert book["cover"]["thumbnail_asset_key"].startswith("comic/")
    assert "path=pages/0" not in book["thumbnail_url"]
    assert (comic_cover_service.content_paths.cover_cache / book["cover"]["thumbnail_asset_key"]).is_file()


def test_list_books_uses_cached_epub_cover_thumbnail_url(monkeypatch, tmp_path):
    monkeypatch.setattr(
        comic_cover_service,
        "content_paths",
        type("Paths", (), {"cover_cache": tmp_path / "cache" / "covers"})(),
    )
    main = tmp_path / "main"
    _write_epub_comic_fixture(main / "comic.epub", _jpeg_bytes())
    read_calls = []

    def fake_read_epub_comic_page_bytes(manifest, asset_path):
        read_calls.append((manifest.format, asset_path))
        return _jpeg_bytes("blue"), "image/jpeg"

    monkeypatch.setattr(
        "app.services.content.comic.comic_cover_service.read_epub_comic_page_bytes",
        fake_read_epub_comic_page_bytes,
        raising=False,
    )
    repo = ComicLibraryRepository(main_dir=main, local_dir=tmp_path / "local")

    [book] = repo.list_books()

    assert read_calls == [("epub", "pages/0")]
    assert book["thumbnail_url"] == (
        f"/api/content/asset?source_id=comic:{book['id']}:0"
        f"&path=cover-thumb&v={book['cover']['version']}"
    )
    assert book["cover"]["thumbnail_asset_key"].startswith("comic/")
    assert "path=pages/0" not in book["thumbnail_url"]
    assert (comic_cover_service.content_paths.cover_cache / book["cover"]["thumbnail_asset_key"]).is_file()


def test_resolve_scoped_filepath_blocks_traversal(tmp_path):
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")

    assert repo.resolve_scoped_filepath("../secret.cbz") is None
    assert repo.resolve_scoped_filepath("local/../secret.cbz") is None


def test_get_filename_for_book_id_resolves_hash_alias(tmp_path):
    write_comic_zip_fixture(tmp_path / "main" / "sample.cbz", {"1.jpg": b"one"})
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")
    book = repo.list_books()[0]

    assert repo.resolve_item_reference(book["id"]) == "sample.cbz"
    assert repo.resolve_item_reference("sample.cbz") == "sample.cbz"


def test_list_books_keeps_invalid_archive_with_error_metadata(tmp_path):
    comic_path = tmp_path / "main" / "bad.cbz"
    comic_path.parent.mkdir(parents=True, exist_ok=True)
    comic_path.write_bytes(b"not a zip")
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")

    books = repo.list_books()

    assert books[0]["filename"] == "bad.cbz"
    assert books[0]["page_count"] == 0
    assert books[0]["metadata"]["error"]


def test_invalid_archive_catalog_item_does_not_resolve_for_opening(tmp_path):
    comic_path = tmp_path / "main" / "bad.cbz"
    comic_path.parent.mkdir(parents=True, exist_ok=True)
    comic_path.write_bytes(b"not a zip")
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")
    book = repo.list_books()[0]

    assert repo.resolve_item_reference(book["id"]) is None
    assert repo.resolve_item_reference("bad.cbz") is None


def test_list_books_keeps_zero_page_archive_with_error_metadata(tmp_path):
    write_comic_zip_fixture(tmp_path / "main" / "empty.cbz", {"notes.txt": b"no images"})
    repo = ComicLibraryRepository(main_dir=tmp_path / "main", local_dir=tmp_path / "local")

    books = repo.list_books()

    assert books[0]["filename"] == "empty.cbz"
    assert books[0]["page_count"] == 0
    assert books[0]["metadata"]["error"]
    assert repo.resolve_item_reference(books[0]["id"]) is None


def test_supported_comic_extensions_include_rar_and_cbr():
    assert ".cbr" in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS
    assert ".rar" in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS
    assert ".epub" in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS


def test_list_books_builds_cbr_manifest_with_archive_tool(monkeypatch, tmp_path):
    main = tmp_path / "main"
    main.mkdir()
    (main / "book.cbr").write_bytes(b"rar")
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.resolve_archive_tool",
        lambda config: ResolvedArchiveTool("7z", "explicit", "7z"),
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.list_rar_pages",
        lambda *args, **kwargs: [
            ComicPageEntry(0, "001.jpg", "pages/0", "image/jpeg", 10),
            ComicPageEntry(1, "002.jpg", "pages/1", "image/jpeg", 20),
        ],
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.generate_comic_cover_metadata",
        lambda manifest: None,
    )
    repo = ComicLibraryRepository(main_dir=main, local_dir=tmp_path / "local")

    [book] = repo.list_books()

    assert book["filename"] == "book.cbr"
    assert book["format"] == "cbr"
    assert book["page_count"] == 2
    assert book["metadata"]["title"] is None


def test_list_books_keeps_cbr_problem_item_when_tool_unavailable(monkeypatch, tmp_path):
    main = tmp_path / "main"
    main.mkdir()
    (main / "book.cbr").write_bytes(b"rar")
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.resolve_archive_tool",
        lambda config: None,
    )
    repo = ComicLibraryRepository(main_dir=main, local_dir=tmp_path / "local")

    [book] = repo.list_books()

    assert book["filename"] == "book.cbr"
    assert book["page_count"] == 0
    assert book["metadata"]["diagnostic_code"] == "rar_backend_unavailable"
    assert book["metadata"]["problem_label"] == "CBR/RAR support unavailable"


def test_list_books_builds_epub_visual_reading_manifest(monkeypatch, tmp_path):
    main = tmp_path / "main"
    main.mkdir()
    epub = main / "comic.epub"
    epub.write_bytes(b"epub")

    def fake_build_epub_comic_manifest(*, archive_path, filename, item_id):
        return build_comic_manifest_from_pages(
            archive_path=archive_path,
            filename=filename,
            item_id=item_id,
            pages=[ComicPageEntry(0, "images/1.png", "pages/0", "image/png", 10)],
            title="EPUB Comic",
            metadata=None,
            format_name="epub",
        )

    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.build_epub_comic_manifest",
        fake_build_epub_comic_manifest,
    )
    monkeypatch.setattr(
        "app.services.content_providers.comic.library_repository.generate_comic_cover_metadata",
        lambda manifest: None,
    )
    repo = ComicLibraryRepository(main_dir=main, local_dir=tmp_path / "local")

    [book] = repo.list_books()

    assert book["filename"] == "comic.epub"
    assert book["format"] == "epub"
    assert book["title"] == "EPUB Comic"
    assert book["page_count"] == 1
