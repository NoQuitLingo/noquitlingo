"""Captured language for teaching requests; the UI locale is not an input."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.language_core import resolve_language_context
from app.models.core.language_schemas import LearningLanguage


class TeachingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    learning_language: LearningLanguage
    content_language: str | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def validate_language(self):
        if self.content_language is not None:
            context = resolve_language_context(
                self.content_language, self.learning_language
            )
            if (
                context.content_language == "und"
                and self.content_language.casefold() != "und"
            ):
                raise ValueError("Malformed content language")
            if context.learning_language != self.learning_language:
                raise ValueError("Content and learning languages disagree")
        return self


class AutomaticHintRequest(TeachingRequest):
    # The server collocation extractor is English-only.
    learning_language: Literal["en"]
