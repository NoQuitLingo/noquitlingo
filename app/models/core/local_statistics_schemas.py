from datetime import date, datetime
from typing import Literal
from pydantic import BaseModel, Field
from app.models.core.performance_schemas import PerformanceResponse


class StatisticsSnapshotRequest(BaseModel):
    timezone: str = Field(default="UTC", min_length=1, max_length=100)


class StatisticsDailyRecord(BaseModel):
    date: date
    sentence_study: int = 0
    reading: int = 0
    visual_reading: int = 0
    youtube: int = 0
    voice: int = 0
    sentence_review_ms: int = 0
    article_review_ms: int = 0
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
    totals: PerformanceResponse


class StatisticsDailyFeed(BaseModel):
    date: date
    feed_id: int
    title: str
    image_url: str | None = None
    normal_seconds: int
    intensive_seconds: int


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
    # Receipt identities are paged from this immutable snapshot. The aggregate
    # is publishable only after all feed and inclusion pages have been saved.
    receipt_rows: int
    feed_rows: int


class StatisticsReceiptPage(BaseModel):
    snapshot_id: str
    event_ids: list[str]
    next_offset: int | None


class StatisticsFeedPage(BaseModel):
    snapshot_id: str
    rows: list[StatisticsDailyFeed]
    next_offset: int | None
