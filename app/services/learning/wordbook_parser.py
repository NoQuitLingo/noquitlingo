from __future__ import annotations

import csv
import io
from dataclasses import dataclass

import chardet

from app.language_core import (
    DEFAULT_LEARNING_LANGUAGE,
    classify_item,
    resolve_content_language,
    resolve_language_context,
)
from app.services.learning.lexical_item import canonicalize_lexical_text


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
    learning_language: str
    entries: tuple[ParsedWordbookEntry, ...]
    duplicate_count: int
    skipped_count: int


def canonicalize_wordbook_entry(
    value: str, learning_language: str = DEFAULT_LEARNING_LANGUAGE
) -> str:
    return canonicalize_lexical_text(value, learning_language)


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
        (
            index
            for index, value in enumerate(rows[0])
            if value.strip().lower() in _ENTRY_HEADERS
        ),
        None,
    )
    if header_index is None:
        return [row[0] for row in rows if row]
    return [row[header_index] for row in rows[1:] if len(row) > header_index]


def parse_wordbook_upload(
    filename: str,
    content: bytes,
    *,
    learning_language: str,
    max_entry_length: int = 200,
) -> ParsedWordbookUpload:
    suffix = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    if suffix not in {"txt", "csv"}:
        raise WordbookParseError("Unsupported file type. Please upload .txt or .csv")

    text = _decode(content)
    values = text.splitlines() if suffix == "txt" else _csv_values(text)
    # Classify the entire list once; definitions and CSV headers are not terms.
    decision = resolve_content_language(text="\n".join(values))
    context = resolve_language_context(decision.content_language, learning_language)
    if context.learning_language != learning_language:
        raise WordbookParseError(
            "The wordbook language is unavailable or does not match"
        )
    entries: list[ParsedWordbookEntry] = []
    seen: set[tuple[str, str]] = set()
    duplicate_count = 0
    skipped_count = 0
    for raw in values:
        display = raw.strip()
        canonical = canonicalize_wordbook_entry(raw, learning_language)
        if (
            not canonical
            or len(display) < 2
            or len(display) > max_entry_length
            or canonical.isdecimal()
        ):
            skipped_count += 1
            continue
        kind = classify_item(raw, learning_language)
        if (kind, canonical) in seen:
            duplicate_count += 1
            continue
        seen.add((kind, canonical))
        entries.append(
            ParsedWordbookEntry(
                kind=kind,
                display_text=display,
                comparison_value=canonical,
            )
        )
    if not entries:
        raise WordbookParseError("The file contains no usable entries")
    return ParsedWordbookUpload(
        learning_language, tuple(entries), duplicate_count, skipped_count
    )
