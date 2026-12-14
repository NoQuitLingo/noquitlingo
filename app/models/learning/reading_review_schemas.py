from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.core.language_schemas import LearningLanguage


READING_REVIEW_PROGRESS_SOURCE_REQUIRED = "progress_source_id_required"


class ReadingReviewItemResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    learning_language: LearningLanguage
    unit_source_id: str
    source_type: str
    title: str
    subtitle: str | None = None
    due_at: datetime
    last_review_at: datetime | None = None
    enrolled_at: datetime
    metadata: dict[str, Any] = Field(default_factory=dict)


class ReadingReviewQueueResponse(BaseModel):
    items: list[ReadingReviewItemResponse] = Field(default_factory=list)
    due_count: int = 0
    total_count: int = 0


class ReadingReviewSignalRequest(BaseModel):
    unit_source_id: str = Field(min_length=1)
    sentence_index: int = Field(ge=0)
    sentence_text: str = Field(min_length=1)
    query: str = Field(min_length=1)
    metadata: dict[str, Any] = Field(default_factory=dict)


class ReadingReviewSignalResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    signal_key: str
    query_type: Literal["word", "phrase"]
    normalized_query: str
    sentence_index: int
    sentence_text: str
    observed_at: datetime
    metadata: dict[str, Any] = Field(
        default_factory=dict,
        validation_alias="metadata_json",
        serialization_alias="metadata",
    )


class ReadingReviewTargetResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    query_type: Literal["word", "phrase"]
    normalized_query: str
    sentence_index: int
    sentence_text: str


class ReadingReviewProgress(BaseModel):
    sentence_index: int | None = Field(default=None, ge=0)


class ReadingReviewProgressRequest(BaseModel):
    progress: ReadingReviewProgress
    # Required by the service after a coordinate migration; optional for older
    # unmigrated enrollments so their existing clients remain compatible.
    unit_source_id: str | None = Field(default=None, min_length=1)


class ReadingReviewProgressResponse(BaseModel):
    session_id: int
    progress: ReadingReviewProgress
    progress_updated_at: datetime


class StartReadingReviewSessionResponse(BaseModel):
    session_id: int
    item: ReadingReviewItemResponse
    resumed: bool
    progress: ReadingReviewProgress | None = None
    signals: list[ReadingReviewSignalResponse] = Field(default_factory=list)
    review_targets: list[ReadingReviewTargetResponse] = Field(default_factory=list)
    highlight_sentence_indexes: list[int] = Field(default_factory=list)


class CompleteReadingReviewSessionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    item_id: int
    session_id: int
    transition_id: int
    signal_count: int
    rating: Literal["Again", "Hard", "Good"]
    answered_at: datetime
    next_due_at: datetime
