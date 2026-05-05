from __future__ import annotations

import mimetypes
import posixpath
import re
from pathlib import Path, PurePosixPath
from zipfile import BadZipFile, ZipFile, is_zipfile

from app.services.content_providers.comic.types import ComicPageEntry


class ComicArchiveError(ValueError):
    pass


SUPPORTED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}
COVER_FILENAME_TOKENS = ("cover", "front", "folder")


def _natural_key(value: str) -> list[object]:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", value)]


def _page_sort_key(value: str) -> tuple[int, list[object]]:
    basename = PurePosixPath(value).name.lower()
    cover_priority = 0 if any(token in basename for token in COVER_FILENAME_TOKENS) else 1
    return cover_priority, _natural_key(value)


def _normalize_entry_name(name: str) -> str:
    if "\\" in name:
        raise ComicArchiveError("Unsafe archive entry path")
    if not name or name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise ComicArchiveError("Unsafe archive entry path")
    normalized = posixpath.normpath(name)
    if normalized in {".", ""} or normalized.startswith("../") or normalized == "..":
        raise ComicArchiveError("Unsafe archive entry path")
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

    names = sorted(entries, key=_page_sort_key)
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
