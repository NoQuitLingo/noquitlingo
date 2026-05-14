from types import SimpleNamespace

from app.services.content import local_book_cover_service as service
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
