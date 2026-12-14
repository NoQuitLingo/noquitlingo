from datetime import date, datetime
from typing import Annotated, Literal
from pydantic import BaseModel, Field, model_validator
from app.language_core import LearningLanguage
from app.models.core.performance_schemas import PerformanceResponse


EventId = Annotated[
    str, Field(min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9:_.-]+$")
]


class StatisticsCandidatePageRequest(BaseModel):
    offset: int = Field(default=0, ge=0)
    event_ids: list[EventId] = Field(min_length=1, max_length=1000)

    @model_validator(mode="after")
    def unique_ids(self):
        if len(set(self.event_ids)) != len(self.event_ids):
            raise ValueError("duplicate_statistics_candidates")
        return self


class StatisticsCandidateSetResponse(BaseModel):
    candidate_set_id: str
    event_count: int


class StatisticsSnapshotRequest(BaseModel):
    timezone: str = Field(default="UTC", min_length=1, max_length=100)
    candidate_event_ids: list[EventId] | None = Field(default=None, max_length=1000)
    candidate_set_id: str | None = Field(default=None, min_length=36, max_length=36)
    candidate_event_count: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def candidate_source(self):
        if (self.candidate_event_ids is None) == (self.candidate_set_id is None):
            raise ValueError("exactly_one_statistics_candidate_source_required")
        if self.candidate_event_ids is not None:
            if self.candidate_event_count is not None or len(
                set(self.candidate_event_ids)
            ) != len(self.candidate_event_ids):
                raise ValueError("invalid_statistics_candidates")
        elif self.candidate_event_count is None:
            raise ValueError("statistics_candidate_count_required")
        return self


class StatisticsDailyRecord(BaseModel):
    date: date
    sentence_study: int = 0
    reading: int = 0
    visual_reading: int = 0
    youtube: int = 0
    voice: int = 0
    sentence_review_ms: int = 0
    article_review_ms: int = 0
    podcast_review_ms: int = 0
    podcast_normal: int = 0
    podcast_intensive: int = 0
    podcast: int = 0


class StatisticsWindowContract(BaseModel):
    days: Literal[30, 84, 365]
    start_inclusive: date
    end_inclusive: date
    feed_start_inclusive: date
    # Timestamp-derived Voice/Review on the boundary date must retain the
    # existing rolling cutoff. Full-day records alone cannot reconstruct it.
    boundary_through: date
    boundary_days: list[StatisticsDailyRecord]
    sentence_review_ms: int = Field(ge=0)
    article_review_ms: int = Field(ge=0)
    podcast_review_ms: int = Field(default=0, ge=0)
    totals: PerformanceResponse


class StatisticsDailyFeed(BaseModel):
    date: date
    feed_id: int
    title: str
    image_url: str | None = None
    normal_seconds: int
    intensive_seconds: int


class StatisticsLearningSummary(BaseModel):
    """Current learning facts, not time-window activity or a vocabulary estimate."""

    learning_language: LearningLanguage
    mastered_words: int = Field(ge=0)
    mastered_phrases: int = Field(ge=0)
    looked_up_words: int = Field(ge=0)
    looked_up_phrases: int = Field(ge=0)
    proficiency_score: float | None
    reading_speed_wpm: int | None
    average_stability_days: float | None
    due_reviews: int = Field(ge=0)


class StatisticsSnapshotResponse(BaseModel):
    snapshot_id: str
    as_of: datetime
    timezone: str
    units: Literal["seconds-review-milliseconds"] = "seconds-review-milliseconds"
    content_date_semantics: Literal["recorded-local-date"] = "recorded-local-date"
    event_date_semantics: Literal["requested-timezone"] = "requested-timezone"
    week_start: Literal["monday"] = "monday"
    coverage_start: date
    coverage_end: date
    daily: list[StatisticsDailyRecord]
    windows: list[StatisticsWindowContract]
    learning_summaries: list[StatisticsLearningSummary] = Field(default_factory=list)
    # Only candidate matches are frozen, in the same database view as totals.
    # Large candidate sets page those matches; small sets return them inline.
    receipt_rows: int
    feed_rows: int
    included_event_ids: list[str] | None
    candidate_event_count: int


class StatisticsReceiptPage(BaseModel):
    snapshot_id: str
    event_ids: list[str]
    next_offset: int | None


class StatisticsFeedPage(BaseModel):
    snapshot_id: str
    rows: list[StatisticsDailyFeed]
    next_offset: int | None
