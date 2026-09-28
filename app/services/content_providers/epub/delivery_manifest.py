"""Immutable shared EPUB projection context and logical image-to-resource map.

No provider locations, credentials, account overlays or temporary source paths.
Articles here are lightweight navigation descriptors, not another chapter copy.
"""

import copy
import hashlib
import posixpath
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.content.content_publication_schemas import SHA256, ZipMemberDelivery
from app.models.content.cover_variant_schemas import PreparedCoverVariants
from app.services.content_providers.epub.asset_service import _validate_relative_path

ARTICLE_DESCRIPTOR_FIELDS = (
    "title",
    "source_id",
    "document_path",
    "href",
    "toc_href",
    "start_fragment",
    "end_fragment",
    "unit_model_version",
)


def article_descriptor(article, *, unit_model_version):
    descriptor = {
        field: copy.deepcopy(article[field])
        for field in ARTICLE_DESCRIPTOR_FIELDS
        if field in article and article[field] is not None
    }
    descriptor.setdefault("title", str(article.get("title") or ""))
    descriptor.setdefault("unit_model_version", unit_model_version)
    return descriptor


def image_resource_key(path: str) -> str:
    # Preserve full logical Unicode paths, without using them as a provider key,
    # filesystem destination or public permission. Same basenames stay distinct.
    return "images/" + hashlib.sha256(path.encode("utf-8")).hexdigest()


def image_aliases(images, opf_dir: str):
    """Freeze the existing full-path, OPF-relative, unique-basename lookup order.

    Aliases name the same qualified extent/object, never duplicate image bytes.
    Compute once at import so image requests need no archive or shared-context IO.
    """
    exact = {image.path: image.key for image in images}
    aliases = dict(exact)
    for image in images:
        if opf_dir and image.path.startswith(opf_dir + "/"):
            aliases.setdefault(image.path[len(opf_dir) + 1 :], image.key)
    basenames = {}
    for image in images:
        name = posixpath.basename(image.path)
        basenames.setdefault(name, []).append(image.key)
    for name, matches in basenames.items():
        if len(matches) == 1:
            aliases.setdefault(name, matches[0])
    return aliases


def prepared_image_name(key: str) -> str:
    # Only keys derived by image_resource_key are admitted by the manifest.
    return key.replace("/", "-") + ".bin"


class EpubPreparedImage(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    sha256: SHA256
    size_bytes: int = Field(ge=0, le=64 * 1024 * 1024)


class EpubImageResource(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    path: str = Field(min_length=1, max_length=65535)
    key: str
    media_type: str = Field(pattern=r"^image/[a-z0-9!#$&^_.+-]+$", max_length=120)
    member: ZipMemberDelivery | None  # None means one prepared original image.
    prepared: EpubPreparedImage | None = None

    @model_validator(mode="after")
    def logical_identity(self):
        if (self.member is None) == (self.prepared is None):
            raise ValueError("image needs exactly one verified representation")
        if _validate_relative_path(self.path, "resource path") != self.path:
            raise ValueError("non-canonical image path")
        if self.key != image_resource_key(self.path):
            raise ValueError("image key does not match logical path")
        return self


class EpubDeliveryManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    format: Literal["epub-resources"] = "epub-resources"
    format_version: Literal[1] = 1
    artifact_key: SHA256
    source_item_id: str = Field(min_length=1, max_length=512)
    opf_dir: str = Field(default="", max_length=65535)
    articles: tuple[dict[str, Any], ...] = Field(max_length=10000)
    images: tuple[EpubImageResource, ...] = Field(max_length=10000)
    cover_key: str | None = None
    cover_variants: PreparedCoverVariants | None = None

    @field_validator("opf_dir")
    @classmethod
    def safe_opf_dir(cls, value):
        if value and _validate_relative_path(value, "OPF directory") != value:
            raise ValueError("non-canonical OPF directory")
        return value

    @field_validator("articles")
    @classmethod
    def descriptors_only(cls, value):
        for item in value:
            if set(item) - set(ARTICLE_DESCRIPTOR_FIELDS):
                raise ValueError("navigation descriptor contains chapter data")
            for key, field in item.items():
                if key == "unit_model_version":
                    if type(field) is not int or field < 1:
                        raise ValueError("invalid unit version")
                elif not isinstance(field, str):
                    raise ValueError("invalid navigation field")
        return value

    @model_validator(mode="after")
    def unique_images(self):
        keys = {image.key for image in self.images}
        if len(keys) != len(self.images):
            raise ValueError("duplicate logical image")
        if self.cover_key is not None and self.cover_key not in keys:
            raise ValueError("cover has no image resource")
        return self
