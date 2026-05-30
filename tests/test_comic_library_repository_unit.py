from io import BytesIO

from PIL import Image

from app.services.content.comic import comic_cover_service
from app.services.content_providers.comic.library_repository import ComicLibraryRepository
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def _jpeg_bytes(color: str = "orange") -> bytes:
    output = BytesIO()
    Image.new("RGB", (720, 1080), color).save(output, format="JPEG")
    return output.getvalue()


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
