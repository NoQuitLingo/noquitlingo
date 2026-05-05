from app.services.content_providers.comic.library_repository import ComicLibraryRepository
from tests.helpers.comic_fixtures import write_comic_zip_fixture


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
