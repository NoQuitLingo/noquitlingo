from __future__ import annotations

import re
import unicodedata
from pathlib import Path

from app.services.content.reading.local_book_library import LocalBookRecord


LOCAL_CACHE_PREFIX = "local-cache/"
_LEGACY_LOCAL_BOOK_CACHE_RE = re.compile(r"^local-cache/local-book-[0-9a-f]{16}\.epub$")


def build_local_book_cache_basename(record: LocalBookRecord) -> str:
    slug = _slugify(record.title) or "local-book"
    suffix = _short_record_suffix(record.id)
    return f"{slug}-{suffix}"


def build_local_book_cache_filename(record: LocalBookRecord) -> str:
    return f"{LOCAL_CACHE_PREFIX}{build_local_book_cache_basename(record)}.epub"


def build_local_book_cache_path(record: LocalBookRecord, cache_dir: Path) -> Path:
    return Path(cache_dir) / f"{build_local_book_cache_basename(record)}.epub"


def legacy_local_book_cache_filename(record: LocalBookRecord) -> str:
    return f"{LOCAL_CACHE_PREFIX}{record.id}.epub"


def legacy_local_book_cache_path(record: LocalBookRecord, cache_dir: Path) -> Path:
    return Path(cache_dir) / f"{record.id}.epub"


def is_legacy_local_book_cache_filename(filename: str) -> bool:
    return bool(_LEGACY_LOCAL_BOOK_CACHE_RE.match(filename.strip()))


def _short_record_suffix(record_id: str) -> str:
    if record_id.startswith("local-book-") and len(record_id) > len("local-book-"):
        return record_id.removeprefix("local-book-")[:8]
    return _slugify(record_id)[:24] or "local-book"


def _slugify(value: str | None) -> str:
    normalized = unicodedata.normalize("NFKC", value or "")
    parts: list[str] = []
    last_was_sep = False
    for char in normalized.lower():
        category = unicodedata.category(char)
        if category[0] in {"L", "N"}:
            parts.append(char)
            last_was_sep = False
        elif not last_was_sep:
            parts.append("-")
            last_was_sep = True
    slug = "".join(parts).strip("-")
    slug = re.sub(r"-+", "-", slug)
    if slug.isdigit() and len(slug) <= 2:
        return ""
    return slug[:80].strip("-")
