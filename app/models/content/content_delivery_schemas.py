"""Versioned logical delivery selections; physical descriptors stay internal.

Neither a selection nor its validator grants access. Public routes authenticate
again; the internal authority requires a service credential AND a live capability.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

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
    BookCoverSelection | PdfDocumentSelection, Field(discriminator="kind")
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
