from pathlib import Path

import pytest

from app.services.content.reading import book_conversion_service
from app.services.content.reading.book_conversion_service import (
    BookConversionError,
    ensure_local_book_epub,
    is_ebook_converter_available,
)
from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord


def record(
    tmp_path,
    fmt="mobi",
    name="book.mobi",
    *,
    title="Book",
    record_id="local-book-abc",
):
    source = tmp_path / "library" / name
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_bytes(b"source")
    return LocalBookRecord(
        id=record_id,
        root=tmp_path / "library",
        folder=source.parent,
        title=title,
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
    item = record(
        tmp_path,
        fmt="epub",
        name="book.epub",
        title="Readable Book",
        record_id="local-book-abcdef1234567890",
    )
    cache_dir = tmp_path / "cache"

    filename = ensure_local_book_epub(
        item,
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=cache_dir,
        converter_binary="",
        timeout_seconds=300,
    )

    assert filename == "local-cache/readable-book-abcdef12.epub"
    assert (cache_dir / "readable-book-abcdef12.epub").read_bytes() == b"source"


def test_ensure_epub_converts_mobi_with_runner(tmp_path):
    calls = []

    def runner(cmd, timeout):
        calls.append((cmd, timeout))
        Path(cmd[2]).write_bytes(b"converted")
        return ""

    filename = ensure_local_book_epub(
        record(
            tmp_path,
            title="The Design of Everyday Things",
            record_id="local-book-251b169974f9fe42",
        ),
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=tmp_path / "cache",
        converter_binary="ebook-convert",
        timeout_seconds=123,
        runner=runner,
    )

    assert filename == "local-cache/the-design-of-everyday-things-251b1699.epub"
    assert calls[0][0][0] == "ebook-convert"
    assert calls[0][0][2].endswith(
        "the-design-of-everyday-things-251b1699.epub"
    )
    assert calls[0][1] == 123


def test_ensure_epub_migrates_legacy_cache_and_log(tmp_path):
    item = record(
        tmp_path,
        title="Legacy Cached Book",
        record_id="local-book-deadbeef12345678",
    )
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    legacy_epub = cache_dir / "local-book-deadbeef12345678.epub"
    legacy_log = cache_dir / "local-book-deadbeef12345678.log"
    legacy_epub.write_bytes(b"legacy-epub")
    legacy_log.write_text("legacy-log", encoding="utf-8")

    def fail_runner(_cmd, _timeout):
        raise AssertionError("existing legacy cache should skip conversion")

    filename = ensure_local_book_epub(
        item,
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=cache_dir,
        converter_binary="ebook-convert",
        timeout_seconds=123,
        runner=fail_runner,
    )

    assert filename == "local-cache/legacy-cached-book-deadbeef.epub"
    assert not legacy_epub.exists()
    assert not legacy_log.exists()
    assert (cache_dir / "legacy-cached-book-deadbeef.epub").read_bytes() == b"legacy-epub"
    assert (cache_dir / "legacy-cached-book-deadbeef.log").read_text(
        encoding="utf-8"
    ) == "legacy-log"


def test_ensure_epub_requires_converter_for_mobi(tmp_path, monkeypatch):
    monkeypatch.setattr(book_conversion_service.shutil, "which", lambda _name: None)

    with pytest.raises(BookConversionError, match="ebook-convert"):
        ensure_local_book_epub(
            record(tmp_path),
            local_epub_dir=tmp_path / "downloads" / "epub",
            converted_epub_dir=tmp_path / "cache",
            converter_binary="",
            timeout_seconds=300,
        )


def test_converter_availability_uses_configured_binary_without_shell_lookup(monkeypatch):
    def fail_lookup(_name):
        raise AssertionError("configured converter path should skip PATH lookup")

    monkeypatch.setattr(book_conversion_service.shutil, "which", fail_lookup)

    assert is_ebook_converter_available("D:/Calibre/ebook-convert.exe") is True


def test_converter_runner_decodes_output_without_windows_locale(monkeypatch):
    calls = []

    def fake_run(command, **kwargs):
        calls.append((command, kwargs))
        return type(
            "Completed",
            (),
            {"stdout": "converted \ufffd", "stderr": "", "returncode": 0},
        )()

    monkeypatch.setattr(book_conversion_service.subprocess, "run", fake_run)

    output = book_conversion_service._run_converter(["ebook-convert", "a", "b"], 12)

    assert output == "converted \ufffd"
    assert calls[0][1]["encoding"] == "utf-8"
    assert calls[0][1]["errors"] == "replace"
