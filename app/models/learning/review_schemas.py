from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field
from app.models.core.language_schemas import LearningLanguage
from app.models.learning.reading_target_review_schemas import TargetUUID

SentenceReviewAction = Literal["forgot", "remembered", "easy"]
SentenceReviewRating = Literal["Again", "Good", "Easy"]


class ReviewQueueItem(BaseModel):
    learning_language: LearningLanguage
    id: int
    source_id: str
    source_type: Optional[str] = None
    sentence_index: int
    sentence_text: str
    source_title: Optional[str] = None
    chapter_title: Optional[str] = None
    cover_url: Optional[str] = None
    highlighted_items: list[str]
    difficulty_type: str
    due_at: datetime
    enrolled_at: datetime
    is_first_review: bool


class ReviewQueueResponse(BaseModel):
    items: list[ReviewQueueItem]
    count: int


class CompleteReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_id: int
    action: SentenceReviewAction


class CorrectReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_id: int
    transition_id: int
    action: SentenceReviewAction


class CompleteReviewResponse(BaseModel):
    item_id: int
    transition_id: int
    action: SentenceReviewAction
    rating: SentenceReviewRating
    answered_at: datetime
    next_due_at: datetime
    corrected_at: Optional[datetime] = None


class CreateReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    learning_language: LearningLanguage
    source_id: str
    sentence_index: int = Field(ge=0)
    sentence_text: str
    highlighted_items: list[str] = Field(default_factory=list)
    difficulty_type: str = "vocabulary"
    enrollment_reason: Literal["lookup", "explicit_sentence"]


class CreateReviewResponse(BaseModel):
    learning_language: LearningLanguage
    id: TargetUUID
    due_at: datetime


class ReviewContextResponse(BaseModel):
    source_id: str | None = None
    content_revision: str | None = None
    sentence_index: int | None = None
    locator_status: Literal["exact", "unavailable"] = "unavailable"
    previous_sentence: Optional[str] = None
    target_sentence: str
    next_sentence: Optional[str] = None
    source_title: Optional[str] = None
    chapter_title: Optional[str] = None
