from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from app.models.core.language_schemas import LearningLanguage


class ReadingMasteryTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_id: str = Field(min_length=1, max_length=512)
    content_revision: str = Field(min_length=1, max_length=256)
    sentence_index: int = Field(ge=0)
    sentence_text: str = Field(min_length=1, max_length=12000)


class LexicalMasteryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    learning_language: LearningLanguage
    item_type: Literal["word", "phrase"]
    operation_id: str | None = Field(
        default=None, min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    text: str = Field(min_length=1, max_length=2048)
    mastered: StrictBool
    reading_target: ReadingMasteryTarget | None = None

    @model_validator(mode="after")
    def validate_reading_target(self) -> Self:
        if self.mastered and self.reading_target is not None:
            raise ValueError(
                "Reading target can only be supplied when adding to review"
            )
        return self


class LexicalMasteryResponse(BaseModel):
    operation_id: str | None
    learning_language: LearningLanguage
    canonical_text: str
    item_type: Literal["word", "phrase"]
    mastered: bool
