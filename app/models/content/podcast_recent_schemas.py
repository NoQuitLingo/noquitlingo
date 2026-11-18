"""Fixed, ephemeral Podcast segment context; independent of a dictionary target."""

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.core.language_schemas import ExplanationLocale, LearningLanguage
from app.models.learning.contextual_lookup_schemas import (
    ContextualLookupHistoryMessage,
    MAX_CONTEXTUAL_LOOKUP_HISTORY_MESSAGES,
)


class PodcastRecentSegment(BaseModel):
    model_config = ConfigDict(
        extra="forbid", str_strip_whitespace=True, allow_inf_nan=False
    )

    capture_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    start_seconds: float = Field(ge=0, le=604_800)
    end_seconds: float = Field(gt=0, le=604_800)
    transcript: str = Field(min_length=1, max_length=4000)

    @model_validator(mode="after")
    def validate_window(self) -> "PodcastRecentSegment":
        if not 14.8 <= self.end_seconds - self.start_seconds <= 15.1:
            raise ValueError("Recent segments require a fixed 15-second window")
        return self


class PodcastRecentQuestionRequest(PodcastRecentSegment):
    learning_language: LearningLanguage
    explanation_locale: ExplanationLocale
    question: str = Field(min_length=1, max_length=1000)
    history: list[ContextualLookupHistoryMessage] = Field(
        default_factory=list, max_length=MAX_CONTEXTUAL_LOOKUP_HISTORY_MESSAGES
    )

    @model_validator(mode="after")
    def validate_history(self) -> "PodcastRecentQuestionRequest":
        if len(self.history) % 2 or any(
            message.role != ("user" if index % 2 == 0 else "assistant")
            for index, message in enumerate(self.history)
        ):
            raise ValueError("History must contain complete user/assistant turns")
        if sum(len(message.content) for message in self.history) > 8000:
            raise ValueError("History exceeds the 8000 character budget")
        questions = [
            " ".join(message.content.casefold().split())
            for message in self.history
            if message.role == "user"
        ] + [" ".join(self.question.casefold().split())]
        if len(set(questions)) != len(questions):
            raise ValueError("Question already present in history")
        return self
