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
ContentUploadFormat = Literal["azw", "azw3", "epub", "mobi", "pdf", "audiobook"]
ContentUploadKind = Literal["reading", "audiobook"]
ContentUploadInputKind = Literal["file", "zip", "folder"]
ContentUploadSessionStatus = Literal[
    "receiving",
    "finalizing",
    "linked",
    "failed",
    "canceled",
    "expired",
]


class ContentUploadError(BaseModel):
    code: str = Field(min_length=1, max_length=80)
    retryable: bool = False


class ContentUploadResponse(BaseModel):
    upload_id: str
    asset_id: str
    content_kind: ContentUploadKind = "reading"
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


class ContentUploadSessionFileCreate(BaseModel):
    relative_path: str = Field(min_length=1, max_length=1024)
    size_bytes: int = Field(ge=0)


class ContentUploadSessionCreate(BaseModel):
    content_kind: Literal["audiobook"]
    input_kind: ContentUploadInputKind
    name: str = Field(min_length=1, max_length=260)
    files: list[ContentUploadSessionFileCreate] = Field(min_length=1, max_length=2048)


class ContentUploadSessionFileResponse(BaseModel):
    file_id: str
    ordinal: int = Field(ge=0)
    relative_path: str
    size_bytes: int = Field(ge=0)
    received_size_bytes: int = Field(ge=0)


class ContentUploadSessionResponse(BaseModel):
    session_id: str
    content_kind: ContentUploadKind
    input_kind: ContentUploadInputKind
    name: str
    status: ContentUploadSessionStatus
    total_size_bytes: int = Field(gt=0)
    received_size_bytes: int = Field(ge=0)
    file_count: int = Field(gt=0)
    files: list[ContentUploadSessionFileResponse]
    max_chunk_bytes: int = Field(gt=0)
    expires_at: datetime
    upload: ContentUploadResponse | None = None
    error: ContentUploadError | None = None
    created_at: datetime
    updated_at: datetime


class ContentUploadSessionListResponse(BaseModel):
    items: list[ContentUploadSessionResponse]


class ContentUploadChunkResponse(BaseModel):
    file_id: str
    received_size_bytes: int = Field(ge=0)
    session_received_size_bytes: int = Field(ge=0)
    session_total_size_bytes: int = Field(gt=0)


class ContentUploadRemovalResponse(BaseModel):
    asset_id: str
    status: Literal["removed"]
    retained_claims: int = Field(ge=0)
    learning_data_retained: bool = True
