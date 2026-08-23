from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class PerformanceStudyTimeBreakdown(BaseModel):
    sentence_study: int = 0
    reading: int = 0
    voice: int = 0
    sentence_review: int = 0
    article_review: int = 0
    review: int = 0
    podcast: int = 0
    visual_reading: int = 0
    youtube: int = 0


class PerformanceStudyTime(BaseModel):
    total_seconds: int = 0
    total_minutes: int = 0
    breakdown: PerformanceStudyTimeBreakdown = Field(
        default_factory=PerformanceStudyTimeBreakdown
    )


class PerformanceReadingBreakdown(BaseModel):
    reading_mode: int = 0
    sentence_study: int = 0
    visual_reading_seconds: int = 0
    visual_reading_pages: int = 0
    visual_reading_sources: int = 0


class PerformanceReadingStats(BaseModel):
    total_words: int = 0
    sessions_count: int = 0
    articles_count: int = 0
    breakdown: PerformanceReadingBreakdown = Field(
        default_factory=PerformanceReadingBreakdown
    )


class PerformanceResponse(BaseModel):
    study_time: PerformanceStudyTime = Field(default_factory=PerformanceStudyTime)
    reading_stats: PerformanceReadingStats = Field(
        default_factory=PerformanceReadingStats
    )


class StudyTimePeriodRow(BaseModel):
    date: str
    label: str | None = None
    period_start: str | None = None
    period_end: str | None = None
    sentence_study: int = 0
    reading: int = 0
    visual_reading: int = 0
    youtube: int = 0
    voice: int = 0
    sentence_review: int = 0
    article_review: int = 0
    review: int = 0
    podcast_normal: int = 0
    podcast_intensive: int = 0
    podcast: int = 0
    total: int = 0


class PerformancePodcastChannel(BaseModel):
    feed_id: int
    title: str
    image_url: str | None = None
    total_seconds: int = 0
    total_minutes: int = 0


class StudyTimeMeta(BaseModel):
    requested_timezone: str | None = None
    resolved_timezone: str | None = None
    granularity: Literal["day", "week", "month"] | None = None
    content_activity_date_source: str | None = None
    db_error: bool = False
    warnings: list[str] = Field(default_factory=list)


class StudyTimeDetailResponse(BaseModel):
    daily: list[StudyTimePeriodRow] = Field(default_factory=list)
    total_seconds: int = 0
    podcast_channels: list[PerformancePodcastChannel] = Field(default_factory=list)
    meta: StudyTimeMeta = Field(default_factory=StudyTimeMeta)
