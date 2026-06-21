from dataclasses import dataclass


@dataclass(frozen=True)
class PdfPageRef:
    index: int
    asset_path: str
    width: int
    height: int


@dataclass(frozen=True)
class PdfMetadata:
    item_id: str
    filename: str
    title: str
    page_count: int
    pages: tuple[PdfPageRef, ...]
