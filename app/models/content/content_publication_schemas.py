"""Internal immutable delivery maps. Never serialize these as public API DTOs.

Paths/provider URLs/credentials are intentionally not part of this contract.
Domain importers validate actual container bytes before constructing these maps.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

SHA256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
ObjectId = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
ResourceKey = Annotated[
    str, Field(min_length=1, max_length=160, pattern=r"^[a-zA-Z0-9_./-]+$")
]
ResourceRole = Literal[
    "source",
    "render_input",
    "canonical",
    "member_map",
    "resource_manifest",
    "package",
    "parse_report",
    "chapter",
    "image",
    "cover",
    "audio",
    "subtitle",
]
PublicationKind = Literal["epub", "pdf", "comic", "audiobook"]


class _Frozen(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


class WholeObjectDelivery(_Frozen):
    kind: Literal["object"] = "object"


class GzipMemberDelivery(_Frozen):
    kind: Literal["gzip_member"] = "gzip_member"
    offset: int = Field(ge=0)
    length: int = Field(gt=0)
    decoded_length: int = Field(gt=0)
    # Existing canonical fragment integrity, not a new whole-file/range checksum.
    sha256: SHA256


class ZipMemberDelivery(_Frozen):
    kind: Literal["zip_member"] = "zip_member"
    method: Literal["stored", "deflate"]
    offset: int = Field(ge=0)
    length: int = Field(ge=0)
    decoded_length: int = Field(ge=0)
    crc32: int = Field(ge=0, le=0xFFFFFFFF)

    @model_validator(mode="after")
    def stored_bounds(self):
        if self.method == "stored" and self.length != self.decoded_length:
            raise ValueError("stored ZIP member lengths must agree")
        return self


Delivery = Annotated[
    WholeObjectDelivery | GzipMemberDelivery | ZipMemberDelivery,
    Field(discriminator="kind"),
]


class ContentResourceSpec(_Frozen):
    key: ResourceKey
    role: ResourceRole
    object_id: ObjectId
    media_type: str = Field(
        pattern=r"^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+$", max_length=120
    )
    delivery: Delivery

    @model_validator(mode="after")
    def valid_role_delivery(self):
        if isinstance(self.delivery, GzipMemberDelivery) and self.role not in {
            "package",
            "parse_report",
            "chapter",
        }:
            raise ValueError("gzip member must be a canonical fragment")
        if isinstance(self.delivery, ZipMemberDelivery) and self.role not in {
            "image",
            "cover",
            "subtitle",
        }:
            raise ValueError("direct ZIP member must be an admitted image/subtitle")
        if self.role in {"package", "parse_report", "chapter"} and not isinstance(
            self.delivery, GzipMemberDelivery
        ):
            raise ValueError("canonical fragments require exact gzip member delivery")
        return self


class ContentUnitSpec(_Frozen):
    source_id: str = Field(min_length=1)
    unit_index: int = Field(ge=0)
    resource_key: ResourceKey


class ContentPublicationSpec(_Frozen):
    format_version: Literal[1] = 1
    kind: PublicationKind
    revision: str = Field(min_length=1, max_length=128)
    build_fingerprint: SHA256
    resources: tuple[ContentResourceSpec, ...]
    units: tuple[ContentUnitSpec, ...]

    @model_validator(mode="after")
    def complete_map(self):
        resources = {resource.key: resource for resource in self.resources}
        if len(resources) != len(self.resources):
            raise ValueError("duplicate resource key")
        roles = {resource.role for resource in self.resources}
        if "source" not in roles or not self.units:
            raise ValueError("publication requires retained source and units")
        if len({unit.source_id for unit in self.units}) != len(self.units) or len(
            {unit.unit_index for unit in self.units}
        ) != len(self.units):
            raise ValueError("duplicate unit identity")
        for unit in self.units:
            resource = resources.get(unit.resource_key)
            if resource is None:
                raise ValueError("unit resource is missing")
            expected_role = {
                "epub": "chapter",
                "pdf": "source",
                "comic": "resource_manifest",
                "audiobook": "audio",
            }[self.kind]
            if resource.role != expected_role:
                raise ValueError("unit resource role does not match its domain")
        if self.kind in {"pdf", "comic"}:
            if not re.fullmatch(r"sha256:[0-9a-f]{64}", self.revision):
                raise ValueError("document revision must bind exact source bytes")
            if sum(resource.role == "source" for resource in self.resources) != 1:
                raise ValueError("document requires one retained source")
            if len(self.units) != 1 or self.units[0].unit_index != 0:
                raise ValueError("PDF/Comic keeps its single existing document unit")
        if self.kind == "epub":
            if len({unit.resource_key for unit in self.units}) != len(self.units):
                raise ValueError("each EPUB unit requires its own canonical fragment")
            if not re.fullmatch(r"[0-9a-f]{64}", self.revision):
                raise ValueError("EPUB revision must be its semantic artifact key")
            for role in (
                "canonical",
                "member_map",
                "package",
                "parse_report",
                "resource_manifest",
            ):
                if sum(resource.role == role for resource in self.resources) != 1:
                    raise ValueError(
                        "EPUB requires one complete canonical/map/context set"
                    )
            canonical = next(
                resource for resource in self.resources if resource.role == "canonical"
            )
            for resource in self.resources:
                if (
                    isinstance(resource.delivery, GzipMemberDelivery)
                    and resource.object_id != canonical.object_id
                ):
                    raise ValueError("canonical fragments must share the packed object")
        if self.kind == "audiobook" and not re.fullmatch(
            r"[0-9a-f]{64}", self.revision
        ):
            raise ValueError("audiobook revision must bind its accepted package")
        if self.kind in {"comic", "audiobook"} and "resource_manifest" not in roles:
            raise ValueError("package requires a durable resource manifest")
        # Distinct independently compressed fragments cannot overlap. Whole-file
        # and image/cover aliases may deliberately refer to the same bytes.
        members = sorted(
            (
                r.delivery
                for r in self.resources
                if isinstance(r.delivery, GzipMemberDelivery)
            ),
            key=lambda m: m.offset,
        )
        if any(
            left.offset + left.length > right.offset
            for left, right in zip(members, members[1:])
        ):
            raise ValueError("canonical members overlap")
        return self
