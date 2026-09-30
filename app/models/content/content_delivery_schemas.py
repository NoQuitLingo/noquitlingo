"""Versioned logical delivery selections; physical descriptors stay internal.

Neither a selection nor its validator grants access. Public routes authenticate
again; the internal authority requires a service credential AND a live capability.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.content.content_publication_schemas import ZipMemberDelivery

Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
Revision = Annotated[
    str, Field(min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_@.\-]+$")
]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    @field_validator("version", mode="before", check_fields=False)
    @classmethod
    def integer_version(cls, value):
        if type(value) is not int:
            raise ValueError("Invalid protocol version")
        return value


ORIGINAL_IMAGE_VARIANT_PATTERN = (
    r"^(?:pages/(?:0|[1-9][0-9]{0,3})|images/[0-9a-f]{64})$"
)
OriginalImageVariant = Annotated[
    str, Field(max_length=71, pattern=ORIGINAL_IMAGE_VARIANT_PATTERN)
]


class OriginalImageSelection(_Strict):
    kind: Literal["original-image"] = "original-image"
    item_id: int = Field(gt=0, le=2**31 - 1)
    variant: OriginalImageVariant
    revision: Revision | None = None


class BookCoverSelection(_Strict):
    kind: Literal["book-cover"] = "book-cover"
    item_id: int = Field(gt=0, le=2**31 - 1)
    variant: Literal["cover-thumb", "cover-large"]
    revision: Revision | None = None


class PdfDocumentSelection(_Strict):
    kind: Literal["pdf-document"] = "pdf-document"
    item_id: int = Field(gt=0, le=2**31 - 1)
    variant: Literal["document"] = "document"
    revision: Revision | None = None


DeliverySelection = Annotated[
    BookCoverSelection | PdfDocumentSelection | OriginalImageSelection,
    Field(discriminator="kind"),
]


class DeliveryResolveRequest(_Strict):
    version: Literal[1] = 1
    selection: DeliverySelection
    # Explicit session routing also retires an unavailable optional delivery hop.
    preference: Literal["auto", "server"] = "auto"
    expected_validator: Digest | None = None


class DeliveryRoute(_Strict):
    url: str
    authorization: Literal["session", "capability"]
    capability: str | None = Field(default=None, repr=False)
    expires_at: int | None = None


class DeliveryResolution(_Strict):
    version: Literal[1] = 1
    selection: DeliverySelection
    validator: Digest
    read: DeliveryRoute
    # This URL still requires ordinary live account auth and exact revision.
    server: DeliveryRoute


class DeliveryAuthorityRequest(_Strict):
    version: Literal[1] = 1
    capability: str = Field(min_length=1, max_length=4096, repr=False)
    method: Literal["GET", "HEAD"]
    range_header: str | None = Field(default=None, max_length=1024)
    if_none_match: str | None = Field(default=None, max_length=8192)
    if_range: str | None = Field(default=None, max_length=8192)


class DeliverySource(_Strict):
    """Internal service-only exact signed request; never embed in public DTOs."""

    url: str = Field(repr=False)
    method: Literal["GET"] = "GET"
    headers: dict[str, str] = Field(repr=False)
    etag: str = Field(repr=False)
    version_id: str | None = Field(default=None, repr=False)
    expires_at: int


class DeliveryAuthorityResponse(_Strict):
    version: Literal[1] = 1
    representation: Literal["whole-object-v1"] = "whole-object-v1"
    # Account-neutral immutable identity, never capability/provider signatures.
    cache_key: Digest
    cache_mode: Literal["complete-image", "bypass"]
    status_code: Literal[200, 206, 304]
    headers: dict[str, str]
    object_size: int = Field(ge=0)
    object_sha256: Digest
    body_length: int = Field(ge=0)
    source: DeliverySource | None = Field(default=None, repr=False)


class WholeOriginalImageAuthorityResponse(DeliveryAuthorityResponse):
    """Same whole-byte wire fields, distinct import-qualified original profile.

    Unlike prepared covers, originals retain tolerated image-container trailing
    bytes. The representation discriminator prevents relaxing cover validation.
    """

    representation: Literal["whole-original-image-v1"] = "whole-original-image-v1"


class ZipMemberImageAuthorityResponse(_Strict):
    """Internal original-image plan; object identity describes the ZIP source."""

    version: Literal[1] = 1
    representation: Literal["zip-member-image-v1"] = "zip-member-image-v1"
    cache_key: Digest
    cache_mode: Literal["complete-image", "bypass"]
    status_code: Literal[200, 304]
    headers: dict[str, str]
    object_size: int = Field(gt=0)
    object_sha256: Digest
    body_length: int = Field(ge=0)
    source: DeliverySource | None = Field(default=None, repr=False)
    member: ZipMemberDelivery

    @model_validator(mode="after")
    def exact_image_span(self):
        if (
            not 0 < self.member.length <= 2 * 1024 * 1024
            or not 0 < self.member.decoded_length <= 2 * 1024 * 1024
            or self.member.offset + self.member.length > self.object_size
            or self.body_length
            != (self.member.decoded_length if self.status_code == 200 else 0)
            or self.cache_mode
            != ("complete-image" if self.status_code == 200 else "bypass")
            or (self.status_code == 304 and self.source is not None)
        ):
            raise ValueError("Invalid original image plan")
        return self


# Keep the existing named whole-object model and constructor wire-compatible.
DeliveryAuthorityResult = Annotated[
    DeliveryAuthorityResponse
    | WholeOriginalImageAuthorityResponse
    | ZipMemberImageAuthorityResponse,
    Field(discriminator="representation"),
]
