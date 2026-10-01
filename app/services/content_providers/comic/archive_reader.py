from __future__ import annotations

import mimetypes
import posixpath
import re
import subprocess
import threading
import time
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile, is_zipfile

from app.services.content_providers.comic.types import ComicPageEntry


class ComicArchiveError(ValueError):
    def __init__(self, message: str, *, diagnostic_code: str = "comic_archive_error"):
        super().__init__(message)
        self.diagnostic_code = diagnostic_code


SUPPORTED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}
DEFAULT_LIST_OUTPUT_BYTES = 2 * 1024 * 1024
DEFAULT_PAGE_BYTES = 50 * 1024 * 1024
DEFAULT_TIMEOUT_SECONDS = 30
MAX_CAPTURED_STDERR_BYTES = 64 * 1024


def _natural_key(value: str) -> list[object]:
    return [
        int(part) if part.isdigit() else part.lower()
        for part in re.split(r"(\d+)", value)
    ]


def _normalize_entry_name(name: str) -> str:
    if any(ord(ch) < 32 for ch in name):
        raise ComicArchiveError(
            "Unsafe archive entry path", diagnostic_code="unsafe_entry_path"
        )
    if "\\" in name:
        raise ComicArchiveError(
            "Unsafe archive entry path", diagnostic_code="unsafe_entry_path"
        )
    if not name or name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise ComicArchiveError(
            "Unsafe archive entry path", diagnostic_code="unsafe_entry_path"
        )
    normalized = posixpath.normpath(name)
    if normalized in {".", ""} or normalized.startswith("../") or normalized == "..":
        raise ComicArchiveError(
            "Unsafe archive entry path", diagnostic_code="unsafe_entry_path"
        )
    return normalized


def _is_junk_entry(path: str) -> bool:
    parts = PurePosixPath(path).parts
    return any(
        part == "__MACOSX" or part.startswith("._") or part.startswith(".")
        for part in parts
    )


def _media_type_for_entry(path: str) -> str | None:
    suffix = PurePosixPath(path).suffix.lower()
    if suffix not in SUPPORTED_IMAGE_EXTENSIONS:
        return None
    guessed, _ = mimetypes.guess_type(path)
    return guessed or "application/octet-stream"


def list_zip_pages(archive_path: Path) -> list[ComicPageEntry]:
    if not is_zipfile(archive_path):
        raise ComicArchiveError("Comic archive is not a valid ZIP/CBZ file")
    try:
        with ZipFile(archive_path) as zf:
            entries: dict[str, int] = {}
            for info in zf.infolist():
                if info.is_dir():
                    continue
                _normalize_entry_name(getattr(info, "orig_filename", info.filename))
                normalized = _normalize_entry_name(info.filename)
                if _is_junk_entry(normalized):
                    continue
                if _media_type_for_entry(normalized) is None:
                    continue
                entries.setdefault(normalized, info.file_size)
    except BadZipFile as exc:
        raise ComicArchiveError("Comic archive is not a valid ZIP/CBZ file") from exc

    names = sorted(entries, key=_natural_key)
    return [
        ComicPageEntry(
            index=index,
            entry_name=name,
            asset_path=f"pages/{index}",
            media_type=_media_type_for_entry(name) or "application/octet-stream",
            byte_size=entries[name],
        )
        for index, name in enumerate(names)
    ]


def read_zip_page_bytes(archive_path: Path, asset_path: str) -> tuple[bytes, str]:
    match = re.fullmatch(r"pages/(\d+)", asset_path or "")
    if not match:
        raise ComicArchiveError("Invalid comic page asset path")
    page_index = int(match.group(1))
    pages = list_zip_pages(archive_path)
    if page_index < 0 or page_index >= len(pages):
        raise ComicArchiveError("Comic page index out of range")
    page = pages[page_index]
    with ZipFile(archive_path) as zf:
        return zf.read(page.entry_name), page.media_type


class SevenZipArchiveRunner:
    def run_text(
        self,
        args: list[str],
        *,
        timeout_seconds: int,
        max_output_bytes: int,
    ) -> str:
        return self.run_bytes(
            args,
            timeout_seconds=timeout_seconds,
            max_output_bytes=max_output_bytes,
        ).decode("utf-8", errors="replace")

    def run_bytes(
        self,
        args: list[str],
        *,
        timeout_seconds: int,
        max_output_bytes: int,
    ) -> bytes:
        return _run_bounded_subprocess(
            args,
            timeout_seconds=timeout_seconds,
            max_output_bytes=max_output_bytes,
        )


def list_rar_pages(
    archive_path: Path,
    *,
    tool_command: str,
    runner: SevenZipArchiveRunner | None = None,
    timeout_seconds: int = DEFAULT_TIMEOUT_SECONDS,
    max_list_output_bytes: int = DEFAULT_LIST_OUTPUT_BYTES,
    max_pages: int | None = None,
) -> list[ComicPageEntry]:
    active_runner = runner or SevenZipArchiveRunner()
    output = active_runner.run_text(
        [tool_command, "l", "-slt", "-sccUTF-8", "--", str(archive_path)],
        timeout_seconds=timeout_seconds,
        max_output_bytes=max_list_output_bytes,
    )
    entries: dict[str, int | None] = {}
    for block in _parse_7z_slt_blocks(output):
        entry_name = block.get("Path")
        if not entry_name or block.get("Folder") == "+":
            continue
        try:
            # 7-Zip emits native separators on Windows even when the RAR stores
            # forward slashes. Normalize only this tool boundary, then apply the
            # same traversal/absolute-path checks; ZIP names remain strict.
            normalized = _normalize_entry_name(entry_name.replace("\\", "/"))
        except ComicArchiveError:
            continue
        if _is_junk_entry(normalized):
            continue
        if _media_type_for_entry(normalized) is None:
            continue
        if block.get("Encrypted") == "+":
            raise ComicArchiveError(
                "Encrypted comic archive", diagnostic_code="archive_encrypted"
            )
        if (
            normalized in entries
            or block.get("Symbolic Link")
            or block.get("Hard Link")
        ):
            raise ComicArchiveError(
                "Ambiguous comic page entry", diagnostic_code="unsafe_entry_path"
            )
        size = _parse_optional_int(block.get("Size"))
        if size is not None and size < 0:
            raise ComicArchiveError("Invalid comic page size")
        entries[normalized] = size

    names = sorted(entries, key=_natural_key)
    if max_pages is not None and len(names) > max_pages:
        raise ComicArchiveError(
            "Comic archive has too many pages",
            diagnostic_code="comic_archive_too_many_pages",
        )
    return [
        ComicPageEntry(
            index=index,
            entry_name=name,
            asset_path=f"pages/{index}",
            media_type=_media_type_for_entry(name) or "application/octet-stream",
            byte_size=entries[name],
        )
        for index, name in enumerate(names)
    ]


def read_rar_page_bytes(
    archive_path: Path,
    entry_name: str,
    *,
    tool_command: str,
    runner: SevenZipArchiveRunner | None = None,
    timeout_seconds: int = DEFAULT_TIMEOUT_SECONDS,
    max_page_bytes: int = DEFAULT_PAGE_BYTES,
) -> tuple[bytes, str]:
    normalized = _normalize_entry_name(entry_name)
    media_type = _media_type_for_entry(normalized)
    if media_type is None:
        raise ComicArchiveError(
            "Comic page entry is not a supported image",
            diagnostic_code="unsupported_image_entry",
        )
    active_runner = runner or SevenZipArchiveRunner()
    data = active_runner.run_bytes(
        # Treat the selected archive name literally: neither wildcards nor a
        # leading '-' may select another page or become a native tool option.
        [tool_command, "x", "-so", "-spd", "--", str(archive_path), normalized],
        timeout_seconds=timeout_seconds,
        max_output_bytes=max_page_bytes,
    )
    if len(data) > max_page_bytes:
        raise ComicArchiveError(
            "Comic page exceeds the configured byte limit",
            diagnostic_code="comic_page_too_large",
        )
    return data, media_type


def _parse_7z_slt_blocks(output: str) -> list[dict[str, str]]:
    blocks: list[dict[str, str]] = []
    current: dict[str, str] = {}
    for raw_line in output.splitlines():
        line = raw_line.rstrip("\r")
        if not line.strip():
            if current:
                blocks.append(current)
                current = {}
            continue
        key, separator, value = line.partition(" = ")
        if separator:
            current[key] = value
    if current:
        blocks.append(current)
    return blocks


def _parse_optional_int(value: str | None) -> int | None:
    if value is None:
        return None
    try:
        return int(value)
    except ValueError:
        return None


def _run_bounded_subprocess(
    args: list[str],
    *,
    timeout_seconds: int,
    max_output_bytes: int,
) -> bytes:
    process = subprocess.Popen(
        args,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        shell=False,
    )
    stdout = bytearray()
    stderr = bytearray()
    overflow = threading.Event()

    def drain(stream, target: bytearray, limit: int) -> None:
        try:
            while True:
                chunk = stream.read(64 * 1024)
                if not chunk:
                    break
                target.extend(chunk)
                if len(target) > limit:
                    del target[limit:]
                    overflow.set()
                    try:
                        process.kill()
                    except ProcessLookupError:
                        pass
                    break
        finally:
            stream.close()

    assert process.stdout is not None
    assert process.stderr is not None
    stdout_thread = threading.Thread(
        target=drain,
        args=(process.stdout, stdout, max_output_bytes),
        daemon=True,
    )
    stderr_thread = threading.Thread(
        target=drain,
        args=(process.stderr, stderr, MAX_CAPTURED_STDERR_BYTES),
        daemon=True,
    )
    stdout_thread.start()
    stderr_thread.start()

    deadline = time.monotonic() + max(timeout_seconds, 1)
    timed_out = False
    while process.poll() is None:
        if overflow.is_set():
            break
        if time.monotonic() > deadline:
            timed_out = True
            try:
                process.kill()
            except ProcessLookupError:
                pass
            break
        time.sleep(0.02)

    try:
        process.wait(timeout=1)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=1)

    stdout_thread.join(timeout=1)
    stderr_thread.join(timeout=1)

    combined_diagnostics = (bytes(stderr) + b"\n" + bytes(stdout[:1024])).decode(
        "utf-8",
        errors="replace",
    )
    if timed_out:
        raise ComicArchiveError(
            "Comic archive tool timed out",
            diagnostic_code="archive_tool_timeout",
        )
    if overflow.is_set():
        raise ComicArchiveError(
            "Comic archive tool output exceeded the configured byte limit",
            diagnostic_code="archive_output_too_large",
        )
    if process.returncode != 0:
        raise ComicArchiveError(
            "Comic archive tool failed",
            diagnostic_code=_diagnostic_code_for_7z_failure(combined_diagnostics),
        )
    return bytes(stdout)


def _diagnostic_code_for_7z_failure(diagnostics: str) -> str:
    lowered = diagnostics.lower()
    if "password" in lowered or "encrypted" in lowered:
        return "archive_encrypted"
    if "unsupported method" in lowered:
        return "archive_unsupported_method"
    return "archive_tool_failed"
