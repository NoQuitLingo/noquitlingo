from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class AnalyticsEventInput(BaseModel):
    event_name: str
    module: str
    action: str
    source: str

    source_type: Optional[str] = None
    content_id: Optional[str] = None
    session_id: Optional[str] = None

    duration_ms: Optional[int] = None
    position_seconds: Optional[float] = None
    count: Optional[int] = None
    success: Optional[bool] = None
    error_code: Optional[str] = None

    event_version: int = 1
    client_event_id: Optional[str] = None
    dedupe_key: str
    attributes: Dict[str, Any] = Field(default_factory=dict)

    occurred_at: datetime


class AnalyticsBatchRequest(BaseModel):
    events: List[AnalyticsEventInput] = Field(default_factory=list)


class AnalyticsBatchResponse(BaseModel):
    accepted: int = 0
    deduped: int = 0
    rejected: int = 0
    errors: List[str] = Field(default_factory=list)


class UserActivityBasicStats(BaseModel):
    total_events: int = 0
    module_counts: Dict[str, int] = Field(default_factory=dict)
    active_days: int = 0
