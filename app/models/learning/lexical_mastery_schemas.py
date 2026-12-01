from typing import Literal

from typing import Self

from pydantic import BaseModel, Field, model_validator


class ReadingMasteryTarget(BaseModel):
    source_id: str = Field(min_length=1, max_length=512)
    content_revision: str = Field(min_length=1, max_length=256)
    sentence_index: int = Field(ge=0)
    sentence_text: str = Field(min_length=1, max_length=12000)


class LexicalMasteryRequest(BaseModel):
    operation_id: str | None = Field(
        default=None, min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    text: str = Field(min_length=1, max_length=2048)
    mastered: bool
    reading_target: ReadingMasteryTarget | None = None

    @model_validator(mode="after")
    def validate_reading_target(self) -> Self:
        if self.mastered and self.reading_target is not None:
            raise ValueError(
                "Reading target can only be supplied when adding to review"
            )
        return self


class LexicalMasteryResponse(BaseModel):
    canonical_text: str
    item_type: Literal["word", "phrase"]
    mastered: bool
