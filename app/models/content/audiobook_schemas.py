from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.datetime_utils import ensure_utc_datetime


class AudiobookMediaAccessResponse(BaseModel):
    audio_url: str = Field(min_length=1)
    cover_url: str | None = None
    expires_in: int = Field(gt=0)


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
    job: AudiobookTranscriptionJobResponse
