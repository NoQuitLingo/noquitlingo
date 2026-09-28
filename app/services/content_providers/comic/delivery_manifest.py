"""Path-free durable Comic directory, bound to one complete archive revision.

Original page encodings are retained for OCR. A page is either a qualified ZIP
member or a prepared original; there is no default second set of display images.
"""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.content.content_publication_schemas import SHA256, ZipMemberDelivery
from app.models.content.cover_variant_schemas import PreparedCoverVariants
from app.services.content_providers.comic.types import ComicMetadata


class _Frozen(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


class ComicDirectoryMetadata(_Frozen):
    item_id: str = Field(min_length=1, max_length=200, pattern=r"^[^:\x00-\x1f]+$")
    filename: str = Field(min_length=1, max_length=1024)
    title: str = Field(min_length=1, max_length=4096)
    format: Literal["cbz", "zip", "cbr", "rar", "epub"]
    source_sha256: SHA256
    source_size: int = Field(gt=0, le=2 * 1024 * 1024 * 1024)
    build_fingerprint: SHA256
    page_count: int = Field(gt=0, le=10_000)
    cover_asset_path: str
    comic_metadata: ComicMetadata
    cover_variants: PreparedCoverVariants | None = None

    @property
    def revision(self) -> str:
        return f"sha256:{self.source_sha256}"

    @property
    def source_id(self) -> str:
        return f"comic:{self.item_id}:0"


class ComicPageMetadata(_Frozen):
    index: int = Field(ge=0)
    asset_path: str = Field(pattern=r"^pages/[0-9]+$")
    media_type: str = Field(pattern=r"^image/[a-z0-9!#$&^_.+-]+$", max_length=120)
    byte_size: int | None = Field(default=None, gt=0, le=2 * 1024 * 1024 * 1024)
    width: int | None = Field(default=None, gt=0, le=100_000)
    height: int | None = Field(default=None, gt=0, le=100_000)
    roles: tuple[Literal["cover"], ...] = ()

    @model_validator(mode="after")
    def page_identity(self):
        if self.asset_path != f"pages/{self.index}" or len(set(self.roles)) != len(
            self.roles
        ):
            raise ValueError("invalid opaque page identity")
        return self


class ComicPreparedImage(_Frozen):
    sha256: SHA256
    size_bytes: int = Field(gt=0, le=2 * 1024 * 1024 * 1024)


class ComicDeliveryPage(ComicPageMetadata):
    member: ZipMemberDelivery | None = None
    prepared: ComicPreparedImage | None = None

    @model_validator(mode="after")
    def exact_original(self):
        if (self.member is None) == (self.prepared is None):
            raise ValueError("page requires exactly one original representation")
        size = self.member.decoded_length if self.member else self.prepared.size_bytes
        if self.byte_size != size:
            raise ValueError("page size differs from its original")
        return self


def validate_comic_pages(metadata: ComicDirectoryMetadata, pages) -> None:
    if len(pages) != metadata.page_count or any(
        page.index != index for index, page in enumerate(pages)
    ):
        raise ValueError("incomplete or unordered comic directory")
    covers = [page.asset_path for page in pages if "cover" in page.roles]
    if covers != [metadata.cover_asset_path]:
        raise ValueError("comic cover must alias exactly one original page")
    for page in pages:
        if page.member is not None and (
            page.member.offset + page.member.length > metadata.source_size
            or page.member.decoded_length != page.byte_size
        ):
            raise ValueError("comic member is outside its source or decoded bounds")


class ComicDeliveryManifest(_Frozen):
    format_version: Literal[1] = 1
    metadata: ComicDirectoryMetadata
    pages: tuple[ComicDeliveryPage, ...]

    @model_validator(mode="after")
    def complete_directory(self):
        validate_comic_pages(self.metadata, self.pages)
        return self
