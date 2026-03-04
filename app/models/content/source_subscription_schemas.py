from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class DiscoverSourceType(str, Enum):
    READING = "reading"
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


class DiscoverSourcesResponse(BaseModel):
    schema_version: str = "1.0"
    items: List[SourceSummary] = Field(default_factory=list)


class DiscoverSourceDetailResponse(BaseModel):
    schema_version: str = "1.0"
    source: SourceDetail


class SubscriptionCreateRequest(BaseModel):
    source_id: str


class SubscriptionInfo(BaseModel):
    subscription_id: int
    source_id: str
    status: str
    pinned: bool = False
    last_opened_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime


class SubscriptionCreateResponse(BaseModel):
    schema_version: str = "1.0"
    subscription: SubscriptionInfo


class SubscriptionListItem(SubscriptionInfo):
    source_type: DiscoverSourceType
    title: str
    cover_url: Optional[str] = None
    summary: Optional[str] = None
    supports: List[LearningMode] = Field(default_factory=list)


class SubscriptionListResponse(BaseModel):
    schema_version: str = "1.0"
    items: List[SubscriptionListItem] = Field(default_factory=list)
