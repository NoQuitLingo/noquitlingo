from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal


@dataclass(frozen=True)
class ComicArchiveFingerprint:
    resolved_path: str
    size_bytes: int
    modified_ns: int
    document_revision: str


@dataclass(frozen=True)
class ComicMetadata:
    title: str | None = None
    series: str | None = None
    number: str | None = None
    volume: str | None = None
    summary: str | None = None
    writers: tuple[str, ...] = ()
    pencillers: tuple[str, ...] = ()
    translators: tuple[str, ...] = ()
    genres: tuple[str, ...] = ()
    tags: tuple[str, ...] = ()
    language: str | None = None
    manga: str | None = None
    reading_direction: Literal["ltr", "rtl", "unknown"] = "unknown"
    page_count: int | None = None

    def to_dict(self) -> dict:
        return {
            "title": self.title,
            "series": self.series,
            "number": self.number,
            "volume": self.volume,
            "summary": self.summary,
            "writers": list(self.writers),
            "pencillers": list(self.pencillers),
            "translators": list(self.translators),
            "genres": list(self.genres),
            "tags": list(self.tags),
            "language": self.language,
            "manga": self.manga,
            "reading_direction": self.reading_direction,
            "page_count": self.page_count,
        }


@dataclass(frozen=True)
class ComicPageEntry:
    index: int
    entry_name: str
    asset_path: str
    media_type: str
    byte_size: int | None = None
    width: int | None = None
    height: int | None = None
    roles: tuple[str, ...] = ()


@dataclass(frozen=True)
class ComicManifest:
    item_id: str
    filename: str
    title: str
    archive_path: Path
    fingerprint: ComicArchiveFingerprint
    format: str
    page_count: int
    pages: tuple[ComicPageEntry, ...]
    cover_asset_path: str | None
    metadata: ComicMetadata = field(default_factory=ComicMetadata)
