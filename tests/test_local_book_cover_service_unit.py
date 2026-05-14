from types import SimpleNamespace

from app.services.content import local_book_cover_service as service
from app.services.content.local_book_cache_names import build_local_book_cache_path
from app.services.content.local_book_library import scan_local_book_library
from tests.helpers.epub_fixtures import EpubFixtureSpec, EpubResource, write_epub_fixture


def test_local_epub_cover_asset_reads_manifest_path_under_opf_dir(monkeypatch, tmp_path):
    library_root = tmp_path / "library" / "books"
    epub_path = library_root / "book.epub"
    write_epub_fixture(
        epub_path,
        EpubFixtureSpec(
            resources=[
                EpubResource("cover", "Images/cover.png", b"cover-bytes", "image/png")
            ],
            cover_id="cover",
        ),
    )
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
        ),
    )

    [record] = scan_local_book_library(library_root)

    assert service.build_local_book_cover_url(record) == (
        f"/api/content/asset?source_id=local-book:{record.id}:0&path=cover"
    )
    assert service.get_local_book_cover_asset(record.id, "cover") == (
        b"cover-bytes",
        "image/png",
    )


def test_convertible_local_book_cover_uses_readable_cache_filename(monkeypatch, tmp_path):
    library_root = tmp_path / "library" / "books"
    mobi_path = library_root / "Book" / "Readable Book.mobi"
    mobi_path.parent.mkdir(parents=True, exist_ok=True)
    mobi_path.write_bytes(b"mobi")
    [record] = scan_local_book_library(library_root)
    cache_dir = tmp_path / "cache" / "converted-epub"
    cached_epub = build_local_book_cache_path(record, cache_dir)
    write_epub_fixture(
        cached_epub,
        EpubFixtureSpec(
            resources=[
                EpubResource("cover", "Images/cover.png", b"cached-cover", "image/png")
            ],
            cover_id="cover",
        ),
    )
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(local_books=library_root, converted_epub_cache=cache_dir),
    )

    assert cached_epub.name.startswith("readable-book-")
    assert service.build_local_book_cover_url(record) == (
        f"/api/content/asset?source_id=local-book:{record.id}:0&path=cover"
    )
    assert service.get_local_book_cover_asset(record.id, "cover") == (
        b"cached-cover",
        "image/png",
    )
