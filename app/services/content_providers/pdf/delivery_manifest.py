"""Revision-bound PDF directory; generated during import, never from a cache hit."""

import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.content.content_publication_schemas import SHA256
from app.models.content.pdf_load_policy import PdfLoadPolicy
from app.models.content.cover_variant_schemas import (
    PreparedCoverSource,
    PreparedCoverVariants,
)
from app.services.content_providers.pdf.types import PdfMetadata


class PdfDeliveryManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    format: Literal["pdf-resources"] = "pdf-resources"
    format_version: Literal[1] = 1
    source_sha256: SHA256
    source_size: int = Field(gt=0, le=2 * 1024 * 1024 * 1024)
    build_fingerprint: SHA256
    metadata: PdfMetadata
    pdf_load_policy: PdfLoadPolicy | None = None
    cover_variants: PreparedCoverVariants | None = None
    source_cover: PreparedCoverSource | None = None

    @model_validator(mode="after")
    def complete_directory(self):
        metadata = self.metadata
        if (
            not 1 <= metadata.page_count <= 10000
            or len(metadata.pages) != metadata.page_count
        ):
            raise ValueError("invalid PDF page count")
        if not metadata.item_id or ":" in metadata.item_id or not metadata.filename:
            raise ValueError("invalid PDF identity")
        for index, page in enumerate(metadata.pages):
            if page.index != index or page.asset_path != f"pages/{index}":
                raise ValueError("invalid PDF page identity")
            if any(
                not math.isfinite(size) or not 0 < size <= 100000
                for size in (page.width, page.height)
            ):
                raise ValueError("invalid PDF page geometry")
            if (page.available and page.error_code is not None) or (
                not page.available
                and page.error_code != "pdf_page_metadata_unavailable"
            ):
                raise ValueError("invalid PDF page availability")
        if (
            self.pdf_load_policy is not None
            and self.pdf_load_policy.page_count != metadata.page_count
        ):
            raise ValueError("PDF policy belongs to another directory")
        return self

    @property
    def revision(self):
        return "sha256:" + self.source_sha256

    @property
    def source_id(self):
        return f"pdf:{self.metadata.item_id}:0"
