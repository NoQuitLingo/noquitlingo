from typing import Literal

from pydantic import BaseModel, Field


class LexicalMasteryRequest(BaseModel):
    operation_id: str | None = Field(
        default=None, min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_-]+$"
    )
    text: str = Field(min_length=1, max_length=2048)
    mastered: bool


class LexicalMasteryResponse(BaseModel):
    canonical_text: str
    item_type: Literal["word", "phrase"]
    mastered: bool
