from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class DiscoverSourceType(str, Enum):
    READING = "reading"
    VISUAL_READING = "visual-reading"
    PODCAST = "podcast"
    AUDIOBOOK = "audiobook"


class LearningMode(str, Enum):
    READING = "reading"
    SENTENCE_STUDY = "sentence_study"
    PODCAST_NORMAL = "podcast_normal"
    PODCAST_INTENSIVE = "podcast_intensive"
    AUDIOBOOK_CASUAL = "audiobook_casual"
    AUDIOBOOK_TIMELINE = "audiobook_timeline"


class SourceSummary(BaseModel):
    source_id: str
    source_type: DiscoverSourceType
    title: str
    cover_url: Optional[str] = None
    summary: Optional[str] = None
    supports: List[LearningMode] = Field(default_factory=list)


class SourceDetail(SourceSummary):
    detail_json: Dict[str, Any] = Field(default_factory=dict)


class DiscoverSourceDetailResponse(BaseModel):
    schema_version: str = "1.0"
    source: SourceDetail


class ModeCapabilityState(str, Enum):
    NATIVE = "native"
    DERIVABLE = "derivable"
    UNSUPPORTED = "unsupported"


class CoverResource(BaseModel):
    thumbnail_url: Optional[str] = None
    image_url: Optional[str] = None
    version: Optional[str] = None


class ModeCapabilitiesResponse(BaseModel):
    schema_version: str = "1.0"
    item_db_id: int
    mode_capabilities: Dict[LearningMode, ModeCapabilityState] = Field(
        default_factory=dict
    )


class PrepareModeRequest(BaseModel):
    mode: LearningMode


class PrepareModeResponse(BaseModel):
    schema_version: str = "1.0"
    item_db_id: int
    mode: LearningMode
    status: str
    message: str


class OpenItemRequest(BaseModel):
    mode: LearningMode


class OpenItemResponse(BaseModel):
    schema_version: str = "1.0"
    path: str
    query: Dict[str, str] = Field(default_factory=dict)


class DownloadRecordItem(BaseModel):
    download_id: int
    source_id: str
    item_db_id: int
    item_id: str
    title: str
    mode: Optional[LearningMode] = None
    storage_backend: str
    local_path: Optional[str] = None
    status: str
    progress_bytes: int
    total_bytes: Optional[int] = None
    last_verified_at: Optional[datetime] = None
    last_error: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class DownloadCreateResponse(BaseModel):
    schema_version: str = "1.0"
    download: DownloadRecordItem


class DownloadListResponse(BaseModel):
    schema_version: str = "1.0"
    items: List[DownloadRecordItem] = Field(default_factory=list)


class DownloadVerifyResponse(BaseModel):
    schema_version: str = "1.0"
    download_id: int
    status: str
    message: str


class SourceCollectionPreviewItem(BaseModel):
    id: str
    source_type: str
    item_id: str
    title: str
    subtitle: Optional[str] = None
    cover_url: Optional[str] = None
    thumbnail_url: Optional[str] = None
    summary: Optional[str] = None
    stat: Optional[str] = None
    is_problem: bool = False
    problem_label: Optional[str] = None
    problem_detail: Optional[str] = None


class SourceCollectionSummary(BaseModel):
    count: int = 0
    previews: List[SourceCollectionPreviewItem] = Field(default_factory=list)


class ContentSourceSummaryResponse(BaseModel):
    schema_version: str = "1.0"
    collections: Dict[str, SourceCollectionSummary] = Field(default_factory=dict)


class LocalSourceLibraryItem(BaseModel):
    item_db_id: int
    item_id: str
    title: str
    item_type: str
    cover_url: Optional[str] = None
    cover: Optional[CoverResource] = None
    summary: Optional[str] = None
    mode_capabilities: Dict[str, str] = Field(default_factory=dict)
    resources: Dict[str, Any] = Field(default_factory=dict)
    published_at: Optional[str] = None
    updated_at: Optional[datetime] = None


class LocalSourceLibrarySource(BaseModel):
    source_db_id: int
    source_id: str
    source_type: str
    title: str
    summary: Optional[str] = None
    cover_url: Optional[str] = None
    items: List[LocalSourceLibraryItem] = Field(default_factory=list)


class LocalSourceLibraryResponse(BaseModel):
    schema_version: str = "1.0"
    sources: List[LocalSourceLibrarySource] = Field(default_factory=list)
