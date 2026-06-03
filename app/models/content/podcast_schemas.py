"""
Podcast Pydantic Schemas.
Moved from app/api/routers/podcast.py to separate concerns.
"""

from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any, Literal
from datetime import datetime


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


class DeviceInfo(BaseModel):
    device_id: str
    device_type: Optional[str]
    last_active: Optional[datetime]


class DeviceListResponse(BaseModel):
    devices: List[DeviceInfo]


class ItunesSearchResult(BaseModel):
    itunes_id: Optional[int] = None
    title: str
    author: Optional[str] = None
    rss_url: Optional[str] = None
    artwork_url: Optional[str] = None
    genre: Optional[str] = None
    episode_count: Optional[int] = None
    is_subscribed: bool = False


class PodcastArtworkResource(BaseModel):
    thumbnail_url: Optional[str] = None
    image_url: Optional[str] = None
    version: Optional[str] = None


class Category(BaseModel):
    id: str
    name: str


class SubscribeRequest(BaseModel):
    rss_url: str


class PreviewRequest(BaseModel):
    rss_url: str


class FeedResponse(BaseModel):
    id: int
    title: str
    description: Optional[str]
    author: Optional[str]
    image_url: Optional[str]
    rss_url: str
    episode_count: Optional[int] = None
    category: Optional[str] = None
    artwork: Optional[PodcastArtworkResource] = None

    class Config:
        from_attributes = True


class EpisodeResponse(BaseModel):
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
    progress_percent: Optional[float] = None
    is_finished: bool = False

    class Config:
        from_attributes = True


class FeedDetailResponse(BaseModel):
    feed: FeedResponse
    episodes: List[EpisodeResponse]
    is_subscribed: bool = False
    total_episodes: int = 0  # Added for pagination support


class ListeningSessionRequest(BaseModel):
    episode_id: int
    listening_mode: Literal["normal", "intensive"] = "normal"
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
    episode_ids: List[int]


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


class StartTranscriptionRequest(BaseModel):
    force: bool = False


class SaveTranscriptionResultRequest(BaseModel):
    full_text: str
    segments: List[Dict[str, Any]]
