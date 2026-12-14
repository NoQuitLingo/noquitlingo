from dataclasses import dataclass


@dataclass(frozen=True)
class PdfPageRef:
    index: int
    asset_path: str
    width: int
    height: int
    available: bool = True
    error_code: str | None = None


@dataclass(frozen=True)
class PdfMetadata:
    item_id: str
    filename: str
    title: str
    page_count: int
    pages: tuple[PdfPageRef, ...]
    raw_language_tag: str | None = None
    detected_language: str | None = None
