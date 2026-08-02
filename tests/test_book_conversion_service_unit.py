from pathlib import Path

import pytest

from app.services.content.reading import book_conversion_service
from app.services.content.reading.book_conversion_service import (
    BookConversionError,
    ensure_local_book_epub,
    is_ebook_converter_available,
)
from app.services.content.reading.local_book_library import (
    LocalBookFormat,
    LocalBookRecord,
)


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
    assert calls[0][0][2].endswith("the-design-of-everyday-things-251b1699.epub")
    assert calls[0][1] == 123


def test_ensure_epub_rebuilds_cached_output_when_source_changes(tmp_path):
    item = record(
        tmp_path, title="Changing Book", record_id="local-book-feedface12345678"
    )
    cache_dir = tmp_path / "cache"
    outputs = [b"converted-v1", b"converted-v2"]
    calls = []

    def runner(cmd, timeout):
        calls.append((cmd, timeout))
        Path(cmd[2]).write_bytes(outputs[len(calls) - 1])
        return ""

    filename = ensure_local_book_epub(
        item,
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=cache_dir,
        converter_binary="ebook-convert",
        timeout_seconds=123,
        runner=runner,
    )
    item.primary_path.write_bytes(b"changed-source")

    second_filename = ensure_local_book_epub(
        item,
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=cache_dir,
        converter_binary="ebook-convert",
        timeout_seconds=123,
        runner=runner,
    )

    assert second_filename == filename
    assert len(calls) == 2
    assert (cache_dir / "changing-book-feedface.epub").read_bytes() == b"converted-v2"


def test_ensure_epub_rebuilds_legacy_cache_without_source_fingerprint(tmp_path):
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
    calls = []

    def runner(cmd, timeout):
        calls.append((cmd, timeout))
        Path(cmd[2]).write_bytes(b"converted")
        return ""

    filename = ensure_local_book_epub(
        item,
        local_epub_dir=tmp_path / "downloads" / "epub",
        converted_epub_dir=cache_dir,
        converter_binary="ebook-convert",
        timeout_seconds=123,
        runner=runner,
    )

    assert filename == "local-cache/legacy-cached-book-deadbeef.epub"
    assert len(calls) == 1
    assert not legacy_epub.exists()
    assert not legacy_log.exists()
    assert (cache_dir / "legacy-cached-book-deadbeef.epub").read_bytes() == b"converted"
    assert (cache_dir / "legacy-cached-book-deadbeef.source.json").is_file()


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


def test_ensure_epub_missing_source_error_omits_absolute_path(tmp_path):
    item = record(tmp_path, fmt="epub", name="missing.epub")
    source_path = item.primary_path
    source_path.unlink()

    with pytest.raises(BookConversionError) as exc_info:
        ensure_local_book_epub(
            item,
            local_epub_dir=tmp_path / "downloads" / "epub",
            converted_epub_dir=tmp_path / "cache",
            converter_binary="",
            timeout_seconds=300,
        )

    assert str(exc_info.value) == "Local book source file does not exist."
    assert str(source_path) not in str(exc_info.value)


def test_ensure_epub_converter_error_omits_absolute_path(tmp_path):
    item = record(tmp_path, fmt="mobi", name="private/book.mobi")
    source_path = item.primary_path

    def runner(cmd, timeout):
        raise RuntimeError(f"failed to convert {cmd[1]}")

    with pytest.raises(BookConversionError) as exc_info:
        ensure_local_book_epub(
            item,
            local_epub_dir=tmp_path / "downloads" / "epub",
            converted_epub_dir=tmp_path / "cache",
            converter_binary="ebook-convert",
            timeout_seconds=300,
            runner=runner,
        )

    assert str(exc_info.value) == "ebook-convert failed."
    assert str(source_path) not in str(exc_info.value)


def test_converter_availability_uses_configured_binary_without_shell_lookup(
    monkeypatch,
):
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


def test_converter_runner_raises_with_captured_output_on_nonzero_exit(monkeypatch):
    calls = []

    def fake_run(command, **kwargs):
        calls.append((command, kwargs))
        return type(
            "Completed",
            (),
            {
                "stdout": "InputFormatPlugin: MOBI Input running",
                "stderr": "libxkbcommon.so.0: cannot open shared object file",
                "returncode": 1,
            },
        )()

    monkeypatch.setattr(book_conversion_service.subprocess, "run", fake_run)

    with pytest.raises(RuntimeError) as exc_info:
        book_conversion_service._run_converter(["ebook-convert", "a", "b"], 12)

    assert "exit status 1" in str(exc_info.value)
    assert "InputFormatPlugin: MOBI Input running" in str(exc_info.value)
    assert "libxkbcommon.so.0" in str(exc_info.value)
    assert calls[0][1]["check"] is False


def test_failed_conversion_logs_converter_output_but_raises_safe_error(
    tmp_path,
    monkeypatch,
):
    item = record(tmp_path, fmt="mobi", name="private/book.mobi")
    cache_dir = tmp_path / "cache"

    def fake_run(_command, **_kwargs):
        return type(
            "Completed",
            (),
            {
                "stdout": "InputFormatPlugin: MOBI Input running",
                "stderr": "libxkbcommon.so.0: cannot open shared object file",
                "returncode": 1,
            },
        )()

    monkeypatch.setattr(book_conversion_service.subprocess, "run", fake_run)

    with pytest.raises(BookConversionError) as exc_info:
        ensure_local_book_epub(
            item,
            local_epub_dir=tmp_path / "downloads" / "epub",
            converted_epub_dir=cache_dir,
            converter_binary="ebook-convert",
            timeout_seconds=300,
        )

    assert str(exc_info.value) == "ebook-convert failed."
    assert str(item.primary_path) not in str(exc_info.value)
    [log_path] = list(cache_dir.glob("*.log"))
    log = log_path.read_text(encoding="utf-8")
    assert "exit status 1" in log
    assert "InputFormatPlugin: MOBI Input running" in log
    assert "libxkbcommon.so.0" in log
