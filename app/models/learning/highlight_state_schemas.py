from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.core.language_schemas import LearningLanguage


class HighlightEntries(BaseModel):
    model_config = ConfigDict(extra="forbid")

    words: list[str]
    phrases: list[str]


class HighlightStateResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal[3]
    learning_language: LearningLanguage
    revision: str
    generated_at: datetime
    wordbook: HighlightEntries
    unfamiliar: HighlightEntries
    mastered: HighlightEntries
