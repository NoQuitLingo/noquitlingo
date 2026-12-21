from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.datetime_utils import ensure_utc_datetime


class AudiobookFeedPreviewRequest(BaseModel):
    feed_url: str = Field(min_length=1, max_length=4096)


class AudiobookFeedPreviewChapter(BaseModel):
    preview_id: str = Field(min_length=1, max_length=80)
    display_order: int = Field(ge=0)
    title: str = Field(min_length=1, max_length=300)
    duration_seconds: int | None = Field(default=None, ge=0)
    file_size_bytes: int | None = Field(default=None, ge=0)
    mime_type: str | None = Field(default=None, max_length=120)


class AudiobookFeedPreviewResponse(BaseModel):
    preview_revision: str = Field(min_length=64, max_length=64)
    preview_token: str = Field(min_length=1)
    title: str = Field(min_length=1, max_length=300)
    author: str | None = Field(default=None, max_length=300)
    publisher: str | None = Field(default=None, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    language: str | None = Field(default=None, max_length=35)
    cover_url: str | None = None
    chapter_count: int = Field(ge=1)
    unsupported_entry_count: int = Field(ge=0)
    known_duration_seconds: int | None = Field(default=None, ge=0)
    duration_complete: bool = False
    ordering_basis: Literal["explicit_episode", "document"]
    ordering_ambiguous: bool = False
    chapters: list[AudiobookFeedPreviewChapter] = Field(default_factory=list)
    chapters_truncated: bool = False


class AudiobookSubscribeRequest(BaseModel):
    feed_url: str = Field(min_length=1, max_length=4096)
    preview_revision: str = Field(min_length=64, max_length=64)
    preview_token: str = Field(min_length=1)


class AudiobookChapter(BaseModel):
    track_id: str = Field(min_length=1, max_length=80)
    track_index: int = Field(ge=0)
    display_order: int = Field(ge=0)
    title: str = Field(min_length=1, max_length=300)
    duration_seconds: int | None = Field(default=None, ge=0)
    start_time_seconds: float = Field(default=0, ge=0)
    end_time_seconds: float | None = Field(default=None, ge=0)
    file_size_bytes: int | None = Field(default=None, ge=0)
    mime_type: str | None = Field(default=None, max_length=120)
    availability: Literal["available", "removed"] = "available"
    transcript_status: Literal[
        "missing", "preparing", "queued", "generating", "ready", "failed"
    ] = "missing"
    media_revision: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def validate_chapter_range(self):
        if (
            self.end_time_seconds is not None
            and self.end_time_seconds <= self.start_time_seconds
        ):
            raise ValueError("end_time_seconds must be greater than start_time_seconds")
        return self


class AudiobookLibraryItem(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    title: str = Field(min_length=1, max_length=300)
    author: str | None = Field(default=None, max_length=300)
    publisher: str | None = Field(default=None, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    language: str | None = Field(default=None, max_length=35)
    cover_image_url: str | None = None
    track_count: int = Field(ge=0)
    has_subtitles: bool = False
    transcript_status: str = "none"
    canonical_id: str | None = None
    managed: bool = False
    subscribed: bool = True
    provenance_label: str | None = Field(default=None, max_length=160)
    feed_id: int | None = Field(default=None, ge=1)
    source_kind: Literal["operator", "managed", "rss"]


class AudiobookBookResponse(AudiobookLibraryItem):
    chapters: list[AudiobookChapter] = Field(default_factory=list)


class AudiobookLibraryResponse(BaseModel):
    items: list[AudiobookLibraryItem] = Field(default_factory=list)
    total: int = Field(ge=0)
    limit: int = Field(ge=1, le=200)
    offset: int = Field(ge=0)


class AudiobookSubscriptionResponse(BaseModel):
    status: Literal["subscribed", "already_subscribed"]
    feed_id: int = Field(ge=1)
    book: AudiobookBookResponse


class AudiobookUnsubscribeResponse(BaseModel):
    status: Literal["unsubscribed", "not_subscribed"]
    feed_id: int = Field(ge=1)


class AudiobookFeedRefreshResponse(BaseModel):
    status: Literal["refreshed", "unchanged", "busy"]
    feed_id: int = Field(ge=1)
    feed_revision: str = Field(min_length=64, max_length=64)
    chapter_count: int = Field(ge=0)


class AudiobookDownloadSourceResponse(BaseModel):
    book_id: str
    track_id: str
    track_index: int = Field(ge=0)
    source_revision: str = Field(
        min_length=64,
        max_length=64,
        description="Publisher metadata revision, not an audio checksum",
    )
    audio_url: str
    relay_url: str | None = None
    content_length: int | None = Field(
        default=None,
        ge=0,
        description="Publisher-declared length; clients verify the actual transfer",
    )
    content_type: str | None = None


class AudiobookTrackMediaAccessResponse(AudiobookDownloadSourceResponse):
    download_source_url: str
    expires_in: int = Field(ge=1)


class AudiobookMediaAccessResponse(BaseModel):
    audio_url: str = Field(min_length=1)
    cover_url: str | None = None
    expires_in: int = Field(gt=0)


class AudiobookTranscriptSegment(BaseModel):
    # Canonical cues retain empty text and finite negative/reversed timestamps;
    # response documentation must not promise a lossy normalization policy.
    start_time: float = Field(allow_inf_nan=False)
    end_time: float = Field(allow_inf_nan=False)
    text: str


class AudiobookTranscriptionJobResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    track_index: int
    status: Literal["queued", "running", "completed", "failed"]
    error_code: str | None = None
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None = None

    @field_validator("created_at", "updated_at", "completed_at", mode="after")
    @classmethod
    def utc_instants(cls, value: datetime | None) -> datetime | None:
        return ensure_utc_datetime(value)


class AudiobookTranscriptionStatusResponse(BaseModel):
    subtitle_revision: str
    job: AudiobookTranscriptionJobResponse | None = None


class AudiobookTranscriptionStartResponse(BaseModel):
    status: Literal["pending"] = "pending"
    job: AudiobookTranscriptionJobResponse | None = None


class AudiobookTrackTranscriptResponse(BaseModel):
    content_language: str = "und"
    audio_language: str = "und"
    track_id: str
    source_revision: str | None = None
    transcript_revision: str | None = None
    status: Literal["missing", "queued", "generating", "ready", "failed"]
    segments: list[AudiobookTranscriptSegment] = Field(default_factory=list)
    job: AudiobookTranscriptionJobResponse | None = None
