from datetime import datetime

from pydantic import BaseModel, Field


class HighlightEntries(BaseModel):
    words: list[str] = Field(default_factory=list)
    phrases: list[str] = Field(default_factory=list)


class HighlightStateResponse(BaseModel):
    schema_version: int = 1
    revision: str
    generated_at: datetime
    wordbook: HighlightEntries
    unfamiliar: HighlightEntries
    mastered: HighlightEntries
