from __future__ import annotations

import xml.etree.ElementTree as ET
from typing import Literal

from app.services.content_providers.comic.types import ComicMetadata


def _text(root: ET.Element, tag: str) -> str | None:
    node = root.find(tag)
    if node is None or node.text is None:
        return None
    value = node.text.strip()
    return value or None


def _split_people(value: str | None) -> tuple[str, ...]:
    if not value:
        return ()
    return tuple(part.strip() for part in value.split(",") if part.strip())


def _page_count(value: str | None) -> int | None:
    if not value:
        return None
    try:
        parsed = int(value)
        return parsed if parsed >= 0 else None
    except ValueError:
        return None


def _reading_direction(manga: str | None) -> Literal["ltr", "rtl", "unknown"]:
    normalized = (manga or "").strip().lower()
    if "righttoleft" in normalized or normalized in {"yes", "rtl"}:
        return "rtl"
    if normalized in {"no", "ltr"}:
        return "ltr"
    return "unknown"


def parse_comic_info_xml(data: bytes) -> ComicMetadata:
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return ComicMetadata()

    manga = _text(root, "Manga")
    return ComicMetadata(
        title=_text(root, "Title"),
        series=_text(root, "Series"),
        number=_text(root, "Number"),
        volume=_text(root, "Volume"),
        summary=_text(root, "Summary"),
        writers=_split_people(_text(root, "Writer")),
        pencillers=_split_people(_text(root, "Penciller")),
        translators=_split_people(_text(root, "Translator")),
        genres=_split_people(_text(root, "Genre")),
        tags=_split_people(_text(root, "Tags")),
        language=_text(root, "LanguageISO"),
        manga=manga,
        reading_direction=_reading_direction(manga),
        page_count=_page_count(_text(root, "PageCount")),
    )
