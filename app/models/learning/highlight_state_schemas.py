from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class HighlightEntries(BaseModel):
    words: list[str] = Field(default_factory=list)
    phrases: list[str] = Field(default_factory=list)


class HighlightStateResponse(BaseModel):
    schema_version: Literal[2] = 2
    revision: str
    generated_at: datetime
    wordbook: HighlightEntries
    unfamiliar: HighlightEntries
    mastered: HighlightEntries
