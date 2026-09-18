from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


ContentUploadStatus = Literal[
    "queued",
    "validating",
    "indexing",
    "ready",
    "failed",
    "removed",
]
ContentUploadFormat = Literal["azw", "azw3", "epub", "mobi", "pdf"]


class ContentUploadError(BaseModel):
    code: str = Field(min_length=1, max_length=80)
    retryable: bool = False


class ContentUploadResponse(BaseModel):
    upload_id: str
    asset_id: str
    status: ContentUploadStatus
    reused: bool = False
    format: str = Field(min_length=1, max_length=32)
    size_bytes: int = Field(gt=0)
    title: str | None = Field(default=None, max_length=200)
    item_id: str | None = None
    source_item_id: int | None = None
    original_filename: str | None = Field(default=None, max_length=260)
    error: ContentUploadError | None = None
    created_at: datetime
    updated_at: datetime


class ContentUploadListResponse(BaseModel):
    items: list[ContentUploadResponse]
    next_cursor: str | None = None


class ContentUploadRemovalResponse(BaseModel):
    asset_id: str
    status: Literal["removed"]
    retained_claims: int = Field(ge=0)
    learning_data_retained: bool = True
