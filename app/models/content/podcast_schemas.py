"""
Podcast Pydantic Schemas.
Moved from app/api/routers/podcast.py to separate concerns.
"""

from pydantic import BaseModel, ConfigDict, Field, model_validator
from typing import List, Optional, Dict, Any, Literal
from datetime import datetime


PODCAST_EPISODE_PAGE_LIMIT = 200
PODCAST_EPISODE_BATCH_LIMIT = 200


class PositionSyncRequest(BaseModel):
    position_seconds: float
    is_finished: bool = False
    duration: Optional[int] = None
    timestamp: float  # Unix timestamp in milliseconds
    device_id: str
    device_type: Optional[str] = "web"
    playback_rate: float = 1.0


class PositionSyncResponse(BaseModel):
    success: bool
    position_seconds: float
    is_finished: bool = False
    server_timestamp: float
    conflict_resolved: bool
    message: Optional[str] = None
    progress_percent: Optional[float] = None


class PodcastPositionState(BaseModel):
    exists: bool
    position_seconds: float
    duration_seconds: float
    is_finished: bool = False
    last_synced_at: Optional[datetime] = None
    server_timestamp: float
    progress_version: Optional[int] = None
    progress_percent: Optional[float] = None


class PodcastCompletionSyncRequest(BaseModel):
    sync_kind: Literal["completion"] = "completion"
    is_finished: Literal[True] = True
    position_seconds: float
    duration_seconds: float
    timestamp: float
    device_id: str
    device_type: Optional[str] = "mobile"
    playback_rate: float = 1.0


class PodcastProgressRepairExpectedState(BaseModel):
    exists: bool
    progress_version: Optional[int] = None
    position_seconds: Optional[float] = None
    is_finished: Optional[bool] = None

    @model_validator(mode="after")
    def validate_expected_state(self):
        if self.exists:
            if self.progress_version is None:
                raise ValueError("progress_version is required when exists is true")
            if self.position_seconds is None:
                raise ValueError("position_seconds is required when exists is true")
            if self.is_finished is None:
                raise ValueError("is_finished is required when exists is true")
        return self


class PodcastProgressRepairRequest(BaseModel):
    sync_kind: Literal["progress_repair"] = "progress_repair"
    position_seconds: float
    duration_seconds: float
    device_id: str
    device_type: Optional[str] = "mobile"
    playback_rate: float = 1.0
    progress_update_policy: Literal["repair_if_unchanged"] = "repair_if_unchanged"
    expected: PodcastProgressRepairExpectedState


class NativeListeningCatchupRequest(BaseModel):
    sync_kind: Literal["native_listening_catchup"] = "native_listening_catchup"
    idempotency_key: str = Field(min_length=1)
    from_position_seconds: float = Field(ge=0, allow_inf_nan=False)
    to_position_seconds: float = Field(ge=0, allow_inf_nan=False)
    occurred_at: float = Field(gt=0, allow_inf_nan=False)
    playback_rate: float = Field(default=1.0, gt=0, allow_inf_nan=False)
    listening_mode: Literal["normal", "intensive"] = "normal"
    timezone: str = Field(default="UTC", min_length=1, max_length=64)


class NativeListeningCatchupResponse(BaseModel):
    accepted: bool
    applied_delta_seconds: int
    equivalent: bool


class PodcastPositionSyncResponse(BaseModel):
    success: bool
    outcome: Literal["applied", "equivalent", "conflict", "ignored"]
    applied: bool
    equivalent: bool
    conflict: bool
    state: PodcastPositionState
    message: Optional[str] = None
    progress_percent: Optional[float] = None


class DeviceInfo(BaseModel):
    device_id: str
    device_type: Optional[str]
    last_active: Optional[datetime]


class DeviceListResponse(BaseModel):
    devices: List[DeviceInfo]


class PodcastDiscoveryCategory(BaseModel):
    slug: str
    name: str


class PodcastArtworkResource(BaseModel):
    thumbnail_url: Optional[str] = None
    image_url: Optional[str] = None
    version: Optional[str] = None


class PodcastDiscoveryEntry(BaseModel):
    title: str
    rss_url: str
    author: Optional[str] = None
    artwork_url: Optional[str] = None
    artwork: Optional[PodcastArtworkResource] = None
    description: Optional[str] = None
    categories: List[PodcastDiscoveryCategory] = Field(default_factory=list)
    language: Optional[str] = None
    episode_count: Optional[int] = None
    explicit: Optional[bool] = None
    is_subscribed: bool = False
    itunes_id: Optional[int] = Field(default=None, deprecated=True)
    genre: Optional[str] = Field(default=None, deprecated=True)


class ItunesSearchResult(PodcastDiscoveryEntry):
    """Deprecated Apple-shaped compatibility wrapper."""


class Category(BaseModel):
    slug: str
    name: str
    id: str = Field(deprecated=True)


class SubscribeRequest(BaseModel):
    rss_url: str
    title: str | None = Field(default=None, max_length=300)


class PreviewRequest(BaseModel):
    rss_url: str


class FeedResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    description: Optional[str]
    author: Optional[str]
    image_url: Optional[str]
    rss_url: str
    episode_count: Optional[int] = None
    category: Optional[str] = None
    artwork: Optional[PodcastArtworkResource] = None
    episode_import_status: Literal["ready", "pending", "failed"] = "ready"


class EpisodeResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    guid: str
    title: str
    description: Optional[str]
    audio_url: str
    file_size: Optional[int]
    duration_seconds: Optional[int]
    chapters: Optional[List[dict]] = None
    image_url: Optional[str]
    artwork: Optional[PodcastArtworkResource] = None
    published_at: Optional[str]
    transcript_status: str
    transcript_segments: Optional[List[dict]] = None  # Time-aligned segments
    # User state for resume playback
    position_seconds: float = 0.0
    position_updated_at_ms: Optional[int] = None
    progress_percent: Optional[float] = None
    is_finished: bool = False


class FeedDetailResponse(BaseModel):
    feed: FeedResponse
    episodes: List[EpisodeResponse]
    is_subscribed: bool = False
    total_episodes: int = 0  # Added for pagination support


class ListeningSessionRequest(BaseModel):
    episode_id: int
    listening_mode: Literal["normal", "intensive"] = "normal"
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    playback_mode: Literal["single", "playlist", "channel"] = "single"
    playlist_id: Optional[str] = None
    source_type: Optional[Literal["single", "playlist", "channel"]] = None
    source_id: Optional[str] = None
    source_name: Optional[str] = None
    order_mode: Literal["ordered", "shuffle"] = "ordered"
    source_order: Optional[Dict[str, Any]] = None


class PodcastPlaybackContextUpdateRequest(BaseModel):
    episode_id: int
    source_type: Literal["single", "playlist", "channel"] = "single"
    source_id: Optional[str] = None
    order_mode: Literal["ordered", "shuffle"] = "ordered"
    source_order: Optional[Dict[str, Any]] = None


class PodcastPlaybackContextResponse(BaseModel):
    mode: Literal["single", "playlist", "channel"]
    playlist_id: Optional[str] = None
    source_type: Literal["single", "playlist", "channel"]
    source_id: Optional[str] = None
    source_name: Optional[str] = None
    order_mode: Literal["ordered", "shuffle"] = "ordered"
    order_seed: Optional[str] = None
    source_order: Optional[Dict[str, Any]] = None
    current_episode_id: Optional[int] = None
    updated_at: datetime


class PodcastCurrentListItemResponse(BaseModel):
    episode: EpisodeResponse
    feed: FeedResponse


class PodcastCurrentListResponse(PodcastPlaybackContextResponse):
    current_episode: PodcastCurrentListItemResponse
    upcoming: List[PodcastCurrentListItemResponse]
    items: List[PodcastCurrentListItemResponse]
    is_complete: bool


class BatchEpisodesRequest(BaseModel):
    episode_ids: List[int] = Field(max_length=PODCAST_EPISODE_BATCH_LIMIT)


class ListeningSessionStartV2Response(BaseModel):
    session_id: int
    session_token: str
    tracking_version: int = 2
    started_at: str


class ListeningSnapshotIngestV2Request(BaseModel):
    session_id: int
    session_token: str | None = None
    seq: int = Field(ge=1)
    client_ts_ms: int
    position_seconds: float = 0.0
    duration_seconds: Optional[float] = None
    playback_rate: float = 1.0
    is_playing: bool
    is_interacting: bool = False
    reason: Literal["heartbeat", "pause", "hidden", "pagehide", "end", "manual"]
    is_finished: bool = False


class ListeningSnapshotIngestV2Response(BaseModel):
    accepted: bool
    applied_delta_seconds: int
    server_total_active_seconds: int
    last_seq: int


class CheckSizeRequest(BaseModel):
    episode_ids: List[int]


class OPMLImportResult(BaseModel):
    total: int
    imported: int
    skipped: int
    errors: List[dict]


class FavoriteToggleResponse(BaseModel):
    success: bool
    episode_id: int
    is_favorite: bool


class FavoriteEpisodeItem(BaseModel):
    episode: Dict[str, Any]
    feed: Dict[str, Any]
    favorited_at: Optional[str] = None


class FavoriteEpisodeIdsResponse(BaseModel):
    episode_ids: List[int]


class PodcastPlaylistItemResponse(BaseModel):
    episode_id: int
    added_at: datetime


class PodcastPlaylistResponse(BaseModel):
    id: str
    name: str
    is_default: bool = False
    created_at: datetime
    updated_at: datetime
    items: List[PodcastPlaylistItemResponse]


class PodcastPlaylistCreateRequest(BaseModel):
    name: str


class PodcastPlaylistRenameRequest(BaseModel):
    name: str


class PodcastPlaylistMoveRequest(BaseModel):
    direction: Literal["up", "down"]


class PodcastPlaylistImportItem(BaseModel):
    episode_id: int
    added_at: Optional[datetime] = None


class PodcastPlaylistImportPayload(BaseModel):
    id: Optional[str] = None
    name: str
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    items: List[PodcastPlaylistImportItem] = Field(default_factory=list)


class PodcastPlaylistImportRequest(BaseModel):
    playlists: List[PodcastPlaylistImportPayload]


class TranscribeResponse(BaseModel):
    status: str
    message: str
    job_id: Optional[str] = None


class PodcastTranscriptionCapability(BaseModel):
    mobile_input: Literal["publisher_url", "mobile_upload", "unavailable"]
    desktop_executor: Literal["desktop_local", "server", "unavailable"]


class StartTranscriptionRequest(BaseModel):
    force: bool = False
    executor: Literal["server", "desktop_local", "publisher_url"] = "server"


class SaveTranscriptionResultRequest(BaseModel):
    full_text: str
    segments: List[Dict[str, Any]]


class FailTranscriptionJobRequest(BaseModel):
    error_code: Optional[str] = Field(default=None, max_length=80)
    error_message: Optional[str] = Field(default=None, max_length=1000)


class PodcastTranscriptionJobResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    episode_id: int
    status: str
    trigger: Optional[str] = None
    provider: Optional[str] = None
    error_code: Optional[str] = None
    error_message: Optional[str] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime


class PodcastTranscriptionJobBatchRequest(BaseModel):
    episode_ids: List[int]


class PodcastTranscriptVersionResponse(BaseModel):
    revision: str = Field(pattern=r"^(missing|legacy|[a-f0-9]{64})$")
    available: bool


class PodcastTranscriptionJobBatchResponse(BaseModel):
    jobs: Dict[int, PodcastTranscriptionJobResponse]
    transcripts: Dict[int, PodcastTranscriptVersionResponse] = Field(
        default_factory=dict
    )
