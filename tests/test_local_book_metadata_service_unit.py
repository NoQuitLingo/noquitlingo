from pathlib import Path

from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord
from app.services.content.reading.local_book_metadata_service import enrich_local_book_metadata
from tests.helpers.epub_fixtures import EpubFixtureSpec, EpubResource, write_epub_fixture


def _record(
    tmp_path: Path,
    *,
    record_id: str = "local-book-test",
    file_name: str = "Book.epub",
    primary_format: str = "epub",
    cover_path: Path | None = None,
) -> LocalBookRecord:
    folder = tmp_path / "library" / "books" / record_id
    folder.mkdir(parents=True, exist_ok=True)
    source_path = folder / file_name
    if not source_path.exists():
        source_path.write_bytes(b"source")
    return LocalBookRecord(
        id=record_id,
        root=tmp_path / "library" / "books",
        folder=folder,
        title="Fixture Book",
        author="Fixture Author",
        language="eng",
        formats=(LocalBookFormat(primary_format, source_path, source_path.stat().st_size),),
        primary_format=primary_format,
        primary_path=source_path,
        cover_path=cover_path,
        metadata_path=None,
        status="ready" if primary_format == "epub" else "needs_conversion",
    )


def _write_epub_with_cover(path: Path) -> None:
    write_epub_fixture(
        path,
        EpubFixtureSpec(
            title="Fixture Book",
            resources=[
                EpubResource(
                    item_id="cover-image",
                    href="Images/cover.jpg",
                    data=b"jpeg-cover",
                    media_type="image/jpeg",
                )
            ],
            cover_id="cover-image",
        ),
    )


def test_epub_with_embedded_cover_returns_ready_without_conversion(tmp_path, monkeypatch):
    from app.services.content.reading import local_book_cover_service

    record = _record(tmp_path, record_id="local-book-epub", file_name="Book.epub")
    _write_epub_with_cover(record.primary_path)
    converted_dir = tmp_path / "cache" / "converted-epub"
    monkeypatch.setattr(
        local_book_cover_service,
        "content_paths",
        type(
            "Paths",
            (),
            {"local_books": record.root, "converted_epub_cache": converted_dir},
        )(),
    )
    conversion_calls: list[list[str]] = []

    def runner(command: list[str], timeout_seconds: int) -> str:
        conversion_calls.append(command)
        return f"timeout={timeout_seconds}"

    result = enrich_local_book_metadata(
        record,
        local_epub_dir=tmp_path / "downloads" / "reading",
        converted_epub_dir=converted_dir,
        converter_binary="ebook-convert",
        timeout_seconds=30,
        runner=runner,
    )

    assert result.metadata_status == "ready"
    assert result.metadata_message is None
    assert result.epub_filename is None
    assert result.cover_url == (
        "/api/content/asset?source_id=local-book:local-book-epub:0&path=cover"
    )
    assert conversion_calls == []


def test_convertible_with_existing_cached_epub_skips_conversion(tmp_path, monkeypatch):
    from app.services.content.reading import local_book_cover_service

    record = _record(
        tmp_path,
        record_id="local-book-1234567890abcdef",
        file_name="Book.mobi",
        primary_format="mobi",
    )
    converted_dir = tmp_path / "cache" / "converted-epub"
    cached_epub = converted_dir / "fixture-book-12345678.epub"
    _write_epub_with_cover(cached_epub)
    monkeypatch.setattr(
        local_book_cover_service,
        "content_paths",
        type(
            "Paths",
            (),
            {"local_books": record.root, "converted_epub_cache": converted_dir},
        )(),
    )
    conversion_calls: list[list[str]] = []

    def runner(command: list[str], timeout_seconds: int) -> str:
        conversion_calls.append(command)
        raise AssertionError("cached EPUB should skip converter")

    result = enrich_local_book_metadata(
        record,
        local_epub_dir=tmp_path / "downloads" / "reading",
        converted_epub_dir=converted_dir,
        converter_binary="ebook-convert",
        timeout_seconds=30,
        runner=runner,
    )

    assert result.metadata_status == "ready"
    assert result.epub_filename == "local-cache/fixture-book-12345678.epub"
    assert result.cover_url == (
        "/api/content/asset?source_id=local-book:local-book-1234567890abcdef:0&path=cover"
    )
    assert conversion_calls == []


def test_convertible_without_cache_and_missing_converter_returns_needs_tool(
    tmp_path, monkeypatch
):
    from app.services.content.reading import book_conversion_service
    from app.services.content.reading import local_book_cover_service

    record = _record(
        tmp_path,
        record_id="local-book-azw3",
        file_name="Book.azw3",
        primary_format="azw3",
    )
    converted_dir = tmp_path / "cache" / "converted-epub"
    monkeypatch.setattr(
        local_book_cover_service,
        "content_paths",
        type(
            "Paths",
            (),
            {"local_books": record.root, "converted_epub_cache": converted_dir},
        )(),
    )
    monkeypatch.setattr(book_conversion_service.shutil, "which", lambda _name: None)

    result = enrich_local_book_metadata(
        record,
        local_epub_dir=tmp_path / "downloads" / "reading",
        converted_epub_dir=converted_dir,
        converter_binary="",
        timeout_seconds=30,
    )

    assert result.metadata_status == "needs_tool"
    assert "ebook-convert" in (result.metadata_message or "")
    assert result.epub_filename is None
    assert result.cover_url is None


def test_convertible_with_external_cover_and_missing_converter_keeps_cover_but_needs_tool(
    tmp_path, monkeypatch
):
    from app.services.content.reading import book_conversion_service
    from app.services.content.reading import local_book_cover_service

    cover = tmp_path / "library" / "books" / "local-book-cover" / "cover.jpg"
    cover.parent.mkdir(parents=True, exist_ok=True)
    cover.write_bytes(b"cover")
    record = _record(
        tmp_path,
        record_id="local-book-cover",
        file_name="Book.mobi",
        primary_format="mobi",
        cover_path=cover,
    )
    converted_dir = tmp_path / "cache" / "converted-epub"
    monkeypatch.setattr(
        local_book_cover_service,
        "content_paths",
        type(
            "Paths",
            (),
            {"local_books": record.root, "converted_epub_cache": converted_dir},
        )(),
    )
    monkeypatch.setattr(book_conversion_service.shutil, "which", lambda _name: None)

    result = enrich_local_book_metadata(
        record,
        local_epub_dir=tmp_path / "downloads" / "reading",
        converted_epub_dir=converted_dir,
        converter_binary="",
        timeout_seconds=30,
    )

    assert result.metadata_status == "needs_tool"
    assert "ebook-convert" in (result.metadata_message or "")
    assert result.epub_filename is None
    assert result.cover_url == (
        "/api/content/asset?source_id=local-book:local-book-cover:0&path=cover"
    )


def test_pdf_with_cover_remains_unsupported(tmp_path, monkeypatch):
    from app.services.content.reading import local_book_metadata_service

    record = _record(
        tmp_path,
        record_id="local-book-pdf",
        file_name="Book.pdf",
        primary_format="pdf",
    )
    monkeypatch.setattr(
        local_book_metadata_service,
        "build_local_book_cover_url",
        lambda _record: "/api/content/asset?source_id=local-book:local-book-pdf:0&path=cover",
    )

    result = enrich_local_book_metadata(
        record,
        local_epub_dir=tmp_path / "downloads" / "reading",
        converted_epub_dir=tmp_path / "cache" / "converted-epub",
        converter_binary="ebook-convert",
        timeout_seconds=30,
    )

    assert result.cover_url == (
        "/api/content/asset?source_id=local-book:local-book-pdf:0&path=cover"
    )
    assert result.epub_filename is None
    assert result.metadata_status == "unsupported"
    assert result.metadata_message == "PDF reading is not supported yet."


def test_convertible_successful_conversion_returns_deterministic_cache_filename(
    tmp_path, monkeypatch
):
    from app.services.content.reading import local_book_cover_service

    record = _record(
        tmp_path,
        record_id="local-book-fedcba0987654321",
        file_name="Book.mobi",
        primary_format="mobi",
    )
    converted_dir = tmp_path / "cache" / "converted-epub"
    monkeypatch.setattr(
        local_book_cover_service,
        "content_paths",
        type(
            "Paths",
            (),
            {"local_books": record.root, "converted_epub_cache": converted_dir},
        )(),
    )
    conversion_calls: list[list[str]] = []

    def runner(command: list[str], timeout_seconds: int) -> str:
        conversion_calls.append(command)
        output_path = Path(command[2])
        _write_epub_with_cover(output_path)
        return f"converted in {timeout_seconds}s"

    result = enrich_local_book_metadata(
        record,
        local_epub_dir=tmp_path / "downloads" / "reading",
        converted_epub_dir=converted_dir,
        converter_binary="ebook-convert",
        timeout_seconds=45,
        runner=runner,
    )

    assert result.metadata_status == "ready"
    assert result.metadata_message is None
    assert result.epub_filename == "local-cache/fixture-book-fedcba09.epub"
    assert result.cover_url == (
        "/api/content/asset?source_id=local-book:local-book-fedcba0987654321:0&path=cover"
    )
    assert len(conversion_calls) == 1
    assert conversion_calls[0][2] == str(
        converted_dir / "fixture-book-fedcba09.epub"
    )
