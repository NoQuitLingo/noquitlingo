"""Private choice over existing source-bound text; never a client text upload."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.datetime_utils import ensure_utc_datetime


class AudiobookTranscriptChoice(BaseModel):
    publication_id: str = Field(min_length=1, max_length=128)
    transcript_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    language: str = Field(min_length=1, max_length=35)
    segment_count: int = Field(ge=0)
    created_at: datetime

    @field_validator("created_at", mode="after")
    @classmethod
    def utc_instant(cls, value: datetime) -> datetime:
        return ensure_utc_datetime(value)


class AudiobookTranscriptChoicesResponse(BaseModel):
    book_id: str
    track_id: str
    source_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    selected_publication_id: str | None
    default_publication_id: str | None
    items: list[AudiobookTranscriptChoice] = Field(max_length=50)
    next_cursor: str | None


class AudiobookTranscriptSelectionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    source_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    publication_id: str = Field(min_length=1, max_length=128)
    # Required even when null: no accidental last-writer-wins replacement.
    expected_publication_id: str | None = Field(min_length=1, max_length=128)


class AudiobookTranscriptSelectionResponse(BaseModel):
    book_id: str
    track_id: str
    source_revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    selected: AudiobookTranscriptChoice
