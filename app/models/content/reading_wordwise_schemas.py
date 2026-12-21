"""Bounded, read-only contextual reading hints. These are not lookup events."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.learning.teaching_schemas import TeachingRequest


class WordWiseTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=80)
    term: str = Field(min_length=1, max_length=160)
    context: str = Field(min_length=1, max_length=280)

    @field_validator("id", "term", "context")
    @classmethod
    def normalize_text(cls, value: str) -> str:
        normalized = " ".join(value.split())
        if not normalized:
            raise ValueError("Text must not be blank")
        return normalized


class WordWiseRequest(TeachingRequest):
    items: list[WordWiseTarget] = Field(min_length=1, max_length=8)

    @model_validator(mode="after")
    def unique_ids(self) -> "WordWiseRequest":
        if len({item.id for item in self.items}) != len(self.items):
            raise ValueError("Target IDs must be unique")
        return self


class WordWiseHint(BaseModel):
    id: str
    status: Literal["ready", "unavailable", "error"]
    gloss: str | None = None


class WordWiseResponse(BaseModel):
    items: list[WordWiseHint]
