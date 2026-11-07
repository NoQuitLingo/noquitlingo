"""Small PDF preparation result, independent of the PDF execution stack."""

from dataclasses import dataclass


@dataclass(frozen=True)
class PdfImportSummary:
    revision: str
    item_id: str
    page_count: int
    manifest_sha256: str
    manifest_size: int
