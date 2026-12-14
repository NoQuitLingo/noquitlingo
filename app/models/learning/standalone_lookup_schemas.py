"""Bounded, non-Reading dictionary assistance; no scene or conversation payloads."""

from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.models.core.language_schemas import ExplanationLocale
from app.models.learning.teaching_schemas import TeachingRequest

STANDALONE_LOOKUP_MAX_CHARACTERS = 2_000
StandaloneLookupStage = Literal["brief", "detail"]


class StandaloneLookupExplainRequest(TeachingRequest):
    text: str = Field(min_length=1, max_length=STANDALONE_LOOKUP_MAX_CHARACTERS)
    stage: StandaloneLookupStage = "brief"
    explanation_locale: ExplanationLocale

    @field_validator("text")
    @classmethod
    def require_selection(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("A selection must contain text.")
        return value


class StandaloneLookupExplainResponse(BaseModel):
    stage: StandaloneLookupStage
    explanation: str = Field(min_length=1, max_length=12_000)
