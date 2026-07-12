from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass

import chardet


_WHITESPACE = re.compile(r"\s+", re.UNICODE)
_ASCII_UPPER = str.maketrans({chr(code): chr(code + 32) for code in range(65, 91)})
_ENTRY_HEADERS = {"word", "term", "phrase"}


class WordbookParseError(ValueError):
    pass


@dataclass(frozen=True)
class ParsedWordbookEntry:
    kind: str
    display_text: str
    comparison_value: str


@dataclass(frozen=True)
class ParsedWordbookUpload:
    entries: tuple[ParsedWordbookEntry, ...]
    duplicate_count: int
    skipped_count: int


def canonicalize_wordbook_entry(value: str) -> str:
    normalized = value.strip().replace("\u2018", "'").replace("\u2019", "'")
    normalized = _WHITESPACE.sub(" ", normalized)
    return normalized.translate(_ASCII_UPPER)


def _decode(content: bytes) -> str:
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        return content.decode("utf-16")
    if content.startswith(b"\xef\xbb\xbf"):
        return content.decode("utf-8-sig")
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        detected = chardet.detect(content)
        encoding = str(detected.get("encoding") or "").lower()
        confidence = float(detected.get("confidence") or 0)
        if confidence < 0.8 or encoding not in {"gb2312", "gbk", "gb18030"}:
            raise WordbookParseError("Unable to determine a supported file encoding")
        try:
            return content.decode("gb18030")
        except UnicodeDecodeError as exc:
            raise WordbookParseError("Unable to decode the uploaded file") from exc


def _csv_values(text: str) -> list[str]:
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return []
    header_index = next(
        (index for index, value in enumerate(rows[0]) if value.strip().lower() in _ENTRY_HEADERS),
        None,
    )
    if header_index is None:
        return [row[0] for row in rows if row]
    return [row[header_index] for row in rows[1:] if len(row) > header_index]


def parse_wordbook_upload(
    filename: str,
    content: bytes,
    *,
    max_entry_length: int = 200,
) -> ParsedWordbookUpload:
    suffix = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    if suffix not in {"txt", "csv"}:
        raise WordbookParseError("Unsupported file type. Please upload .txt or .csv")

    text = _decode(content)
    values = text.splitlines() if suffix == "txt" else _csv_values(text)
    entries: list[ParsedWordbookEntry] = []
    seen: set[str] = set()
    duplicate_count = 0
    skipped_count = 0
    for raw in values:
        display = _WHITESPACE.sub(" ", raw.strip())
        canonical = canonicalize_wordbook_entry(raw)
        if (
            len(display) < 2
            or len(display) > max_entry_length
            or canonical.isdecimal()
        ):
            skipped_count += 1
            continue
        if canonical in seen:
            duplicate_count += 1
            continue
        seen.add(canonical)
        entries.append(
            ParsedWordbookEntry(
                kind="phrase" if " " in canonical else "word",
                display_text=display,
                comparison_value=canonical,
            )
        )
    if not entries:
        raise WordbookParseError("The file contains no usable entries")
    return ParsedWordbookUpload(tuple(entries), duplicate_count, skipped_count)
