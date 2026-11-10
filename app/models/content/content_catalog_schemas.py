"""Small selector contracts, independent of provider or publication payloads."""

from typing import Any, Literal

from pydantic import BaseModel, Field


class IndexedEpubCatalogItem(BaseModel):
    id: str
    filename: str
    title: str
    cover_url: str | None
    thumbnail_url: str | None
    summary: str | None
    size_bytes: int | None
    # Existing metadata is JSON-valued; keep its public representation intact.
    author: Any = None
    lang: Any = None
    source_format: Any = None
    indexed_epub_book_id: Any = None
    index_status: Any = None
    epub_parse_quality_status: Any = None
    epub_parse_warning_count: Any = None
    article_count: int | None = Field(
        ge=0,
        description=(
            "Active indexed units, shared by Reading and Study; null when the "
            "index is not ready and Reading requires the legacy fallback."
        ),
    )


class IndexedEpubCatalogResponse(BaseModel):
    source_type: Literal["epub"]
    items: list[IndexedEpubCatalogItem]


class OtherContentCatalogResponse(BaseModel):
    source_type: Literal["comic", "pdf", "plain_text"]
    items: list[dict[str, Any]]
