from io import BytesIO
import sys
from types import SimpleNamespace

from PIL import Image

from app.services.content.reading import local_book_cover_service as service
from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_path,
)
from app.services.content.reading.local_book_library import scan_local_book_library
from tests.helpers.epub_fixtures import (
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


def test_local_epub_cover_asset_reads_manifest_path_under_opf_dir(
    monkeypatch, tmp_path
):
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


def _png_bytes(color: str = "green") -> bytes:
    output = BytesIO()
    Image.new("RGB", (120, 180), color).save(output, format="PNG")
    return output.getvalue()


def test_local_epub_cover_metadata_falls_back_to_manifest_image(monkeypatch, tmp_path):
    library_root = tmp_path / "library" / "books"
    epub_path = library_root / "book.epub"
    write_epub_fixture(
        epub_path,
        EpubFixtureSpec(
            resources=[
                EpubResource(
                    "title-image", "Images/titlepage.png", _png_bytes(), "image/png"
                )
            ],
        ),
    )
    cover_cache = tmp_path / "cache" / "covers"
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
            cover_cache=cover_cache,
        ),
    )
    [record] = scan_local_book_library(library_root)

    metadata = service.generate_local_book_cover_metadata(record)

    assert metadata is not None
    assert (cover_cache / metadata["thumbnail_asset_key"]).is_file()


def test_local_book_cover_metadata_renders_pdf_first_page(monkeypatch, tmp_path):
    library_root = tmp_path / "library" / "books"
    book_dir = library_root / "PdfBook"
    book_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (240, 360), "purple").save(book_dir / "PdfBook.pdf", format="PDF")
    cover_cache = tmp_path / "cache" / "covers"
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
            cover_cache=cover_cache,
        ),
    )
    [record] = scan_local_book_library(library_root)

    metadata = service.generate_local_book_cover_metadata(record)

    assert metadata is not None
    assert metadata["thumbnail_mime"] == "image/webp"
    assert (cover_cache / metadata["thumbnail_asset_key"]).is_file()


def test_pdf_cover_render_uses_shared_serialized_pdfium_runtime(monkeypatch, tmp_path):
    pdf_path = tmp_path / "book.pdf"
    pdf_path.write_bytes(b"%PDF fake")
    runtime_calls: list[str] = []

    class _Runtime:
        @staticmethod
        def run_serialized_pdfium(operation, *args):
            runtime_calls.append("render")
            return operation(*args)

        @staticmethod
        def LimitedBytesIO(_max_bytes):
            return BytesIO()

    class _Bitmap:
        def to_pil(self):
            return Image.new("RGB", (120, 180), "purple")

        def close(self):
            return None

    class _Page:
        def get_size(self):
            return 120, 180

        def render(self, *, scale):
            assert scale == 1.5
            return _Bitmap()

        def close(self):
            return None

    class _Document:
        def __len__(self):
            return 1

        def __getitem__(self, index):
            assert index == 0
            return _Page()

        def close(self):
            return None

    monkeypatch.setattr(service, "pdf_runtime", _Runtime, raising=False)
    monkeypatch.setattr(service, "_safe_primary_pdf_path", lambda _record: pdf_path)
    monkeypatch.setitem(
        sys.modules,
        "pypdfium2",
        SimpleNamespace(PdfDocument=lambda _path: _Document()),
    )

    result = service._read_pdf_first_page_cover(SimpleNamespace())

    assert result is not None
    assert runtime_calls == ["render"]


def test_local_book_cover_asset_serves_pdf_first_page(monkeypatch, tmp_path):
    library_root = tmp_path / "library" / "books"
    book_dir = library_root / "PdfBook"
    book_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (240, 360), "purple").save(book_dir / "PdfBook.pdf", format="PDF")
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
        ),
    )
    [record] = scan_local_book_library(library_root)

    result = service.get_local_book_cover_asset(record.id, "cover")

    assert result is not None
    image_data, content_type = result
    assert content_type == "image/png"
    with Image.open(BytesIO(image_data)) as image:
        assert image.width > 0
        assert image.height > 0


def test_local_book_cover_detects_folder_webp_sidecar(monkeypatch, tmp_path):
    library_root = tmp_path / "library" / "books"
    book_dir = library_root / "Book"
    book_dir.mkdir(parents=True, exist_ok=True)
    (book_dir / "Book.epub").write_bytes(b"epub-placeholder")
    Image.new("RGB", (800, 1200), "orange").save(book_dir / "folder.webp")
    cover_cache = tmp_path / "cache" / "covers"
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
            cover_cache=cover_cache,
        ),
    )
    [record] = scan_local_book_library(library_root)

    metadata = service.generate_local_book_cover_metadata(record)

    assert metadata is not None
    assert (cover_cache / metadata["thumbnail_asset_key"]).is_file()


def test_local_book_cover_asset_finds_user_library_folder_record(monkeypatch, tmp_path):
    library_root = tmp_path / "library"
    builtin_root = library_root / "books"
    user_root = library_root / "Shelf"
    book_dir = user_root / "Book"
    book_dir.mkdir(parents=True, exist_ok=True)
    builtin_root.mkdir(parents=True, exist_ok=True)
    (book_dir / "Book.epub").write_bytes(b"epub-placeholder")
    cover_path = book_dir / "cover.jpg"
    cover_bytes = _png_bytes("navy")
    cover_path.write_bytes(cover_bytes)
    [record] = scan_local_book_library(
        user_root,
        library_root_kind="folder",
        library_folder_prefix="Shelf",
    )
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=builtin_root,
            library=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
        ),
    )

    assert service.get_local_book_cover_asset(record.id, "cover") == (
        cover_bytes,
        "image/jpeg",
    )


def test_convertible_local_book_cover_uses_readable_cache_filename(
    monkeypatch, tmp_path
):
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


def test_local_book_cover_metadata_generates_cached_thumbnail(monkeypatch, tmp_path):
    library_root = tmp_path / "library" / "books"
    book_dir = library_root / "Book"
    book_dir.mkdir(parents=True, exist_ok=True)
    (book_dir / "Book.epub").write_bytes(b"epub-placeholder")
    cover_path = book_dir / "cover.jpg"
    Image.new("RGB", (800, 1200), "red").save(cover_path)
    [record] = scan_local_book_library(library_root)
    cover_cache = tmp_path / "cache" / "covers"
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
            cover_cache=cover_cache,
        ),
    )

    metadata = service.generate_local_book_cover_metadata(record)

    assert metadata is not None
    assert metadata["thumbnail_mime"] == "image/webp"
    assert metadata["large_mime"] == "image/webp"
    assert metadata["version"]
    assert metadata["source_version"]
    assert metadata["width"] <= 320
    assert metadata["height"] <= 480
    thumbnail_path = cover_cache / metadata["thumbnail_asset_key"]
    large_path = cover_cache / metadata["large_asset_key"]
    assert thumbnail_path.is_file()
    assert large_path.is_file()
    assert service.get_local_book_cover_asset(
        record.id,
        "cover-thumb",
        cover_metadata=metadata,
    ) == (thumbnail_path.read_bytes(), "image/webp")
    large_asset = service.get_local_book_cover_asset(
        record.id,
        "cover-large",
        cover_metadata=metadata,
    )
    assert large_asset == (large_path.read_bytes(), "image/webp")
    with Image.open(BytesIO(large_asset[0])) as image:
        assert image.width <= 768
        assert image.height <= 1152

    def fail_source_read(_record):
        raise AssertionError("unchanged cover metadata should use filesystem identity")

    monkeypatch.setattr(service, "_read_cover_source", fail_source_read)
    assert service.reuse_local_book_cover_metadata(record, metadata) == metadata


def test_local_book_cover_large_lazily_generates_for_old_metadata(
    monkeypatch, tmp_path
):
    library_root = tmp_path / "library" / "books"
    book_dir = library_root / "Book"
    book_dir.mkdir(parents=True, exist_ok=True)
    (book_dir / "Book.epub").write_bytes(b"epub-placeholder")
    cover_path = book_dir / "cover.jpg"
    Image.new("RGB", (1600, 2400), "blue").save(cover_path)
    [record] = scan_local_book_library(library_root)
    cover_cache = tmp_path / "cache" / "covers"
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=library_root,
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
            cover_cache=cover_cache,
        ),
    )

    result = service.get_local_book_cover_asset(
        record.id,
        "cover-large",
        cover_metadata={
            "thumbnail_asset_key": "local-book/book/v1-thumb.webp",
            "thumbnail_mime": "image/webp",
            "version": "v1",
        },
    )

    assert result is not None
    assert result[1] == "image/webp"
    assert (cover_cache / "local-book" / record.id / "v1-large.webp").is_file()
    with Image.open(BytesIO(result[0])) as image:
        assert image.width <= 768
        assert image.height <= 1152


def test_local_book_cover_thumb_rejects_unsafe_cache_asset_key(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(
            local_books=tmp_path / "library" / "books",
            converted_epub_cache=tmp_path / "cache" / "converted-epub",
            cover_cache=tmp_path / "cache" / "covers",
        ),
    )

    assert (
        service.get_local_book_cover_asset(
            "book-1",
            "cover-thumb",
            cover_metadata={"thumbnail_asset_key": "../evil.webp"},
        )
        is None
    )
