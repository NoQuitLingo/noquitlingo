"""Internal immutable EPUB projection context, never an authorization grant.

Raw package trees and personal state are deliberately absent. The producer runs
bounded canonical preflight before model hydration; these types are not a byte or
memory admission owner. The serialized bytes, not mutable nested Python values,
are the reusable/cacheable representation.
"""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.content_contracts.content_publication_schemas import SHA256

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


def validate_article_descriptors(value):
    """Shared unchanged descriptor policy for import and projection contexts."""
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


class EpubCoreContextV1(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    format: Literal["epub-core-context"] = "epub-core-context"
    format_version: Literal[1] = 1
    artifact_key: SHA256
    item_id: int = Field(gt=0, le=2**31 - 1)
    source_item_id: str = Field(min_length=1, max_length=512)
    articles: tuple[dict[str, Any], ...] = Field(min_length=1, max_length=10000)
    toc: tuple[dict[str, Any], ...]
    image_aliases: dict[str, str]

    @field_validator("format_version", mode="before")
    @classmethod
    def exact_version(cls, value):
        if type(value) is not int:
            raise ValueError("Invalid context version")
        return value

    @field_validator("articles")
    @classmethod
    def exact_descriptors(cls, value):
        return validate_article_descriptors(value)
