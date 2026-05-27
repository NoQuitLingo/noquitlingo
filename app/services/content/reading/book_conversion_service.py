from __future__ import annotations

import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path

from app.services.content.reading.local_book_library import (
    CONVERTIBLE_FORMATS,
    LocalBookRecord,
)
from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_path,
    legacy_local_book_cache_path,
)


class BookConversionError(RuntimeError):
    pass


def ensure_local_book_epub(
    record: LocalBookRecord,
    *,
    local_epub_dir: Path,
    converted_epub_dir: Path,
    converter_binary: str,
    timeout_seconds: int,
    runner: Callable[[list[str], int], str] | None = None,
) -> str:
    if not record.primary_path or not record.primary_format:
        raise BookConversionError("Local book has no readable source file.")

    source_path = record.primary_path
    if not source_path.is_file():
        raise BookConversionError(f"Local book source file does not exist: {source_path}")

    converted_epub_dir.mkdir(parents=True, exist_ok=True)
    output_path = build_local_book_cache_path(record, converted_epub_dir)
    legacy_path = legacy_local_book_cache_path(record, converted_epub_dir)

    _migrate_legacy_cache_artifact(legacy_path, output_path)

    if record.primary_format == "epub":
        if _has_cached_epub(output_path):
            return _local_cache_filename(output_path)
        shutil.copy2(source_path, output_path)
        return _local_cache_filename(output_path)

    if record.primary_format not in CONVERTIBLE_FORMATS:
        raise BookConversionError(
            f"Local {record.primary_format.upper()} resources cannot be opened for reading yet."
        )

    if _has_cached_epub(output_path):
        return _local_cache_filename(output_path)

    executable = _resolve_converter_binary(converter_binary)
    command = [executable, str(source_path), str(output_path), "--flow-size", "0"]
    try:
        if runner:
            output = runner(command, timeout_seconds)
        else:
            output = _run_converter(command, timeout_seconds)
    except Exception as exc:
        _write_conversion_log(output_path, str(exc))
        raise BookConversionError(f"ebook-convert failed: {exc}") from exc

    if not _has_cached_epub(output_path):
        _write_conversion_log(output_path, output or "Converter produced no EPUB output.")
        raise BookConversionError("ebook-convert did not produce an EPUB file.")
    if output:
        _write_conversion_log(output_path, output)
    return _local_cache_filename(output_path)


def _local_cache_filename(output_path: Path) -> str:
    return f"local-cache/{output_path.name}"


def _migrate_legacy_cache_artifact(legacy_path: Path, output_path: Path) -> None:
    if legacy_path == output_path or not legacy_path.is_file() or output_path.exists():
        return
    output_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(legacy_path), str(output_path))
    legacy_log = legacy_path.with_suffix(".log")
    output_log = output_path.with_suffix(".log")
    if legacy_log.is_file() and not output_log.exists():
        shutil.move(str(legacy_log), str(output_log))


def _has_cached_epub(path: Path) -> bool:
    return path.is_file() and path.stat().st_size > 0


def _resolve_converter_binary(configured_binary: str) -> str:
    configured = configured_binary.strip()
    if configured:
        return configured
    discovered = shutil.which("ebook-convert")
    if discovered:
        return discovered
    raise BookConversionError(
        "ebook-convert is required to convert MOBI/AZW/AZW3 local books to EPUB."
    )


def is_ebook_converter_available(configured_binary: str) -> bool:
    if configured_binary.strip():
        return True
    return shutil.which("ebook-convert") is not None


def _run_converter(command: list[str], timeout_seconds: int) -> str:
    completed = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout_seconds,
        check=True,
    )
    return "\n".join(
        part for part in (completed.stdout.strip(), completed.stderr.strip()) if part
    )


def _write_conversion_log(output_path: Path, content: str) -> None:
    log_path = output_path.with_suffix(".log")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_path.write_text(content, encoding="utf-8")
