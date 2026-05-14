from pathlib import Path

import pytest

from app.services.content.book_conversion_service import (
    BookConversionError,
    ensure_local_book_epub,
)
from app.services.content.local_book_library import LocalBookFormat, LocalBookRecord


def record(tmp_path, fmt="mobi", name="book.mobi"):
    source = tmp_path / "library" / name
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_bytes(b"source")
    return LocalBookRecord(
        id="local-book-abc",
        root=tmp_path / "library",
        folder=source.parent,
        title="Book",
        author=None,
        language=None,
        formats=(LocalBookFormat(fmt, source, source.stat().st_size),),
        primary_format=fmt,
        primary_path=source,
        cover_path=None,
        metadata_path=None,
        status="needs_conversion" if fmt != "epub" else "ready",
    )


def test_ensure_epub_copies_external_epub_to_cache(tmp_path):
    item = record(tmp_path, fmt="epub", name="book.epub")
    cache_dir = tmp_path / "cache"

    filename = ensure_local_book_epub(
        item,
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=cache_dir,
        converter_binary="",
        timeout_seconds=300,
    )

    assert filename == "local-cache/local-book-abc.epub"
    assert (cache_dir / "local-book-abc.epub").read_bytes() == b"source"


def test_ensure_epub_converts_mobi_with_runner(tmp_path):
    calls = []

    def runner(cmd, timeout):
        calls.append((cmd, timeout))
        Path(cmd[2]).write_bytes(b"converted")
        return ""

    filename = ensure_local_book_epub(
        record(tmp_path),
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=tmp_path / "cache",
        converter_binary="ebook-convert",
        timeout_seconds=123,
        runner=runner,
    )

    assert filename == "local-cache/local-book-abc.epub"
    assert calls[0][0][0] == "ebook-convert"
    assert calls[0][1] == 123


def test_ensure_epub_requires_converter_for_mobi(tmp_path):
    with pytest.raises(BookConversionError, match="ebook-convert"):
        ensure_local_book_epub(
            record(tmp_path),
            local_epub_dir=tmp_path / "downloads" / "epub",
            converted_epub_dir=tmp_path / "cache",
            converter_binary="",
            timeout_seconds=300,
        )
