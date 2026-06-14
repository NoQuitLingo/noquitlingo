from datetime import datetime
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


ContentReviewType = Literal["reading_chapter", "podcast_episode"]
ContentReviewItemStatus = Literal["active", "archived"]
ContentReviewSignalType = Literal[
    "reading_review_token", "podcast_unclear_sentence"
]
ContentReviewSessionStatus = Literal[
    "active", "completed", "abandoned", "interrupted"
]


class ContentReviewSignalUpsert(BaseModel):
    signal_type: ContentReviewSignalType
    signal_key: str
    sentence_index: int
    sentence_text: str
    signal_text: Optional[str] = None
    start_time_seconds: Optional[float] = None
    end_time_seconds: Optional[float] = None
    mark_count: int = 0
    review_fail_count: int = 0
    metadata: Dict[str, Any] = Field(default_factory=dict)


class ContentReviewItemResponse(BaseModel):
    id: int
    user_id: str
    review_type: ContentReviewType
    source_type: str
    content_scope_id: str
    title: str
    subtitle: Optional[str] = None
    status: ContentReviewItemStatus
    current_stage: int
    next_due_at: datetime
    last_reviewed_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime
    metadata: Dict[str, Any] = Field(
        default_factory=dict,
        alias="metadata_json",
        serialization_alias="metadata",
    )

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)


class ContentReviewSignalResponse(BaseModel):
    id: int
    review_item_id: int
    user_id: str
    signal_type: ContentReviewSignalType
    signal_key: str
    sentence_index: int
    sentence_text: str
    signal_text: Optional[str] = None
    start_time_seconds: Optional[float] = None
    end_time_seconds: Optional[float] = None
    mark_count: int
    review_fail_count: int
    last_marked_at: Optional[datetime] = None
    last_review_failed_at: Optional[datetime] = None
    metadata: Dict[str, Any] = Field(
        default_factory=dict,
        alias="metadata_json",
        serialization_alias="metadata",
    )

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)


class ContentReviewSessionResponse(BaseModel):
    id: int
    review_item_id: int
    user_id: str
    review_type: ContentReviewType
    status: ContentReviewSessionStatus
    started_at: datetime
    ended_at: Optional[datetime] = None
    signal_count: Optional[int] = None
    result_stage: Optional[int] = None
    result_next_due_at: Optional[datetime] = None
    progress_state: Optional[Dict[str, Any]] = None
    progress_updated_at: Optional[datetime] = None
    result_summary: Optional[Dict[str, Any]] = None

    model_config = ConfigDict(from_attributes=True)


class PodcastReviewProgressState(BaseModel):
    review_type: Literal["podcast_episode"]
    active_signal_key: Optional[str] = None
    completed_signal_keys: List[str] = Field(default_factory=list)
    session_fail_counts: Dict[str, int] = Field(default_factory=dict)
    revealed_signal_keys: List[str] = Field(default_factory=list)
    context_visible_signal_keys: List[str] = Field(default_factory=list)
    review_complete: bool = False


class ContentReviewQueueResponse(BaseModel):
    items: List[ContentReviewItemResponse] = Field(default_factory=list)
    due_count: int
    total_count: int


class StartContentReviewSessionResponse(BaseModel):
    review_session_id: int
    item: ContentReviewItemResponse
    resumed: bool = False
    progress_state: Optional[PodcastReviewProgressState] = None


class UpdateContentReviewProgressRequest(BaseModel):
    progress_state: PodcastReviewProgressState


class UpdateContentReviewProgressResponse(BaseModel):
    review_session_id: int
    progress_state: PodcastReviewProgressState


class ContentReviewSessionResultResponse(BaseModel):
    review_item_id: int
    review_session_id: int
    status: Literal["completed", "abandoned", "interrupted"]
    result_stage: Optional[int] = None
    result_next_due_at: Optional[datetime] = None
    signal_count: int = 0
    result_summary: Dict[str, Any] = Field(default_factory=dict)


class CompleteContentReviewRequest(BaseModel):
    review_session_id: int
    signal_count: int = 0
    signals: List[ContentReviewSignalUpsert] = Field(default_factory=list)
    result_summary: Dict[str, Any] = Field(default_factory=dict)


class AbandonContentReviewRequest(BaseModel):
    review_session_id: int
    result_summary: Dict[str, Any] = Field(default_factory=dict)


class PodcastUnclearMarkPayload(BaseModel):
    sentence: Optional[str] = None
    sentence_index: int
    source_id: str
    marked_at_time: Optional[float] = None
    start_time: float
    end_time: float
    mark_count: int = 1
    jump_count: int = 0
    last_marked_at: Optional[str] = None
    auto_replay_count_used: int = 0


class EnqueuePodcastContentReviewRequest(BaseModel):
    unclear_marks: Optional[List[PodcastUnclearMarkPayload]] = None


class EnqueuePodcastContentReviewResponse(BaseModel):
    item_id: int
    created: bool
