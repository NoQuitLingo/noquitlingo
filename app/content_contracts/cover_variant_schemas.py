"""Private import metadata for small, immutable shelf-cover derivatives."""

import hashlib
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.content_contracts.content_publication_schemas import SHA256

COVER_SOURCE_NAME = "cover-source.bin"
COVER_SOURCE_MAX_BYTES = 16 * 1024 * 1024

COVER_VARIANT_RECIPE = 1
COVER_VARIANT_MAX_BYTES = 2 * 1024 * 1024
COVER_VARIANT_SIZES = {"cover-thumb": (320, 480), "cover-large": (768, 1152)}


class PreparedCoverSource(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    sha256: SHA256
    size_bytes: int = Field(gt=0, le=COVER_SOURCE_MAX_BYTES)
    media_type: Literal["image/jpeg", "image/png", "image/webp"]


class PreparedCoverImage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    sha256: SHA256
    size_bytes: int = Field(gt=0, le=COVER_VARIANT_MAX_BYTES)
    width: int = Field(gt=0, le=768)
    height: int = Field(gt=0, le=1152)


class PreparedCoverVariants(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    recipe_version: Literal[1] = COVER_VARIANT_RECIPE
    thumb: PreparedCoverImage
    large: PreparedCoverImage

    @model_validator(mode="after")
    def bounded_dimensions(self):
        if self.thumb.width > 320 or self.thumb.height > 480:
            raise ValueError("Invalid cover thumbnail dimensions")
        return self

    def images(self):
        return (("cover-thumb", self.thumb), ("cover-large", self.large))

    def shelf_metadata(self) -> dict:
        # These are typed resource aliases, not filesystem/provider destinations.
        version = hashlib.sha256(
            f"{self.recipe_version}:{self.thumb.sha256}:{self.large.sha256}".encode()
        ).hexdigest()
        return {
            "thumbnail_asset_key": "cover-thumb",
            "large_asset_key": "cover-large",
            "version": version,
            "thumbnail_mime": "image/webp",
            "large_mime": "image/webp",
            "width": self.thumb.width,
            "height": self.thumb.height,
            "large_width": self.large.width,
            "large_height": self.large.height,
        }
