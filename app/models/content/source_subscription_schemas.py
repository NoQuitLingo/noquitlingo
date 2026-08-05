from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field, field_validator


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
    canonical_id: Optional[str] = None
    track_count: Optional[int] = None
    is_problem: bool = False
    problem_label: Optional[str] = None
    problem_detail: Optional[str] = None


class LibraryFolderMetadata(BaseModel):
    root_kind: Optional[str] = None
    folder_key: Optional[str] = None
    rel_path: Optional[str] = None
    parent_dirs: List[str] = Field(default_factory=list)


class LibraryCollectionMatchRules(BaseModel):
    folder_keys: List[str] = Field(default_factory=list)
    folder_prefixes: List[str] = Field(default_factory=list)
    item_ids: List[str] = Field(default_factory=list)


class LocalSourceLibraryCollection(BaseModel):
    collection_db_id: int
    collection_key: str
    title: str
    summary: Optional[str] = None
    item_count: int = 0
    origin: str = "fallback"
    pinned_home: bool = False
    home_sort_order: Optional[int] = None
    match_rules: LibraryCollectionMatchRules = Field(
        default_factory=LibraryCollectionMatchRules
    )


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
    library_folder: Optional[LibraryFolderMetadata] = None
    index_status: Optional[str] = None
    index_error: Optional[str] = None
    indexed_units: Optional[int] = None
    source_format: Optional[str] = None
    published_at: Optional[str] = None
    updated_at: Optional[datetime] = None


class LibraryCollectionAIPreviewRequest(BaseModel):
    source_id: str = Field(
        default="builtin:reading:local",
        min_length=1,
        max_length=200,
    )
    instruction: str = Field(min_length=1, max_length=1000)

    @field_validator("source_id", "instruction")
    @classmethod
    def _strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned


class LibraryCollectionAIBook(BaseModel):
    item_id: str
    title: str
    author: Optional[str] = None
    summary: Optional[str] = None
    language: Optional[str] = None
    source_format: Optional[str] = None
    published_at: Optional[str] = None
    folder_label: Optional[str] = None


class LibraryCollectionAICollection(BaseModel):
    title: str = Field(min_length=1, max_length=100)
    summary: str = Field(min_length=1, max_length=600)
    item_ids: List[str] = Field(default_factory=list, max_length=300)

    @field_validator("title", "summary")
    @classmethod
    def _strip_collection_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned

    @field_validator("item_ids")
    @classmethod
    def _clean_item_ids(cls, values: List[str]) -> List[str]:
        cleaned = list(
            dict.fromkeys(value.strip() for value in values if value.strip())
        )
        if any(len(value) > 500 for value in cleaned):
            raise ValueError("item ids must not exceed 500 characters")
        return cleaned


class LibraryCollectionAICandidate(LibraryCollectionAICollection):
    candidate_key: str = Field(min_length=1, max_length=64)
    item_count: int
    items: List[LibraryCollectionAIBook] = Field(default_factory=list)


class LibraryCollectionAIPreviewQuality(BaseModel):
    status: str = "verified"
    checked_item_count: int = 0
    fallback_item_count: int = 0
    fallback_item_ids: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)


class LibraryCollectionAIPreviewResponse(BaseModel):
    schema_version: str = "1.0"
    source_id: str
    instruction: str
    inventory_fingerprint: str
    model: Optional[str] = None
    quality: LibraryCollectionAIPreviewQuality = Field(
        default_factory=LibraryCollectionAIPreviewQuality
    )
    collections: List[LibraryCollectionAICandidate] = Field(default_factory=list)
    unclassified_items: List[LibraryCollectionAIBook] = Field(default_factory=list)


class LibraryCollectionAIPendingPreviewRequest(BaseModel):
    source_id: str = Field(
        default="builtin:reading:local",
        min_length=1,
        max_length=200,
    )

    @field_validator("source_id")
    @classmethod
    def _strip_source_id(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned


class LibraryCollectionAIExistingAssignment(BaseModel):
    collection_key: str = Field(min_length=1, max_length=200)
    item_ids: List[str] = Field(default_factory=list, max_length=300)

    @field_validator("collection_key")
    @classmethod
    def _strip_collection_key(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned

    @field_validator("item_ids")
    @classmethod
    def _clean_item_ids(cls, values: List[str]) -> List[str]:
        cleaned = list(
            dict.fromkeys(value.strip() for value in values if value.strip())
        )
        if any(len(value) > 500 for value in cleaned):
            raise ValueError("item ids must not exceed 500 characters")
        return cleaned


class LibraryCollectionAIPendingExistingCandidate(
    LibraryCollectionAIExistingAssignment
):
    title: str
    summary: Optional[str] = None
    item_count: int = 0
    items: List[LibraryCollectionAIBook] = Field(default_factory=list)


class LibraryCollectionAIPendingPreviewResponse(BaseModel):
    schema_version: str = "1.0"
    source_id: str
    instruction: str
    inventory_fingerprint: str
    collection_fingerprint: str
    model: Optional[str] = None
    quality: LibraryCollectionAIPreviewQuality = Field(
        default_factory=LibraryCollectionAIPreviewQuality
    )
    pending_item_count: int = 0
    existing_collections: List[LibraryCollectionAIPendingExistingCandidate] = Field(
        default_factory=list
    )
    proposed_collections: List[LibraryCollectionAICandidate] = Field(
        default_factory=list
    )
    unclassified_items: List[LibraryCollectionAIBook] = Field(default_factory=list)


class LibraryCollectionAIPendingApplyRequest(BaseModel):
    source_id: str = Field(
        default="builtin:reading:local",
        min_length=1,
        max_length=200,
    )
    inventory_fingerprint: str = Field(min_length=64, max_length=64)
    collection_fingerprint: str = Field(min_length=64, max_length=64)
    pending_item_ids: List[str] = Field(min_length=1, max_length=300)
    existing_assignments: List[LibraryCollectionAIExistingAssignment] = Field(
        default_factory=list,
        max_length=12,
    )
    proposed_collections: List[LibraryCollectionAICollection] = Field(
        default_factory=list,
        max_length=12,
    )

    @field_validator(
        "source_id", "inventory_fingerprint", "collection_fingerprint"
    )
    @classmethod
    def _strip_pending_apply_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned

    @field_validator("inventory_fingerprint", "collection_fingerprint")
    @classmethod
    def _validate_fingerprint(cls, value: str) -> str:
        try:
            int(value, 16)
        except ValueError as exc:
            raise ValueError("must be a SHA-256 hex digest") from exc
        return value.lower()

    @field_validator("pending_item_ids")
    @classmethod
    def _clean_pending_item_ids(cls, values: List[str]) -> List[str]:
        cleaned = list(
            dict.fromkeys(value.strip() for value in values if value.strip())
        )
        if not cleaned:
            raise ValueError("must contain at least one item id")
        if any(len(value) > 500 for value in cleaned):
            raise ValueError("item ids must not exceed 500 characters")
        return cleaned


class LibraryCollectionAIApplyRequest(BaseModel):
    source_id: str = Field(
        default="builtin:reading:local",
        min_length=1,
        max_length=200,
    )
    instruction: str = Field(min_length=1, max_length=1000)
    inventory_fingerprint: str = Field(min_length=64, max_length=64)
    collections: List[LibraryCollectionAICollection] = Field(
        min_length=1,
        max_length=12,
    )

    @field_validator("source_id", "instruction", "inventory_fingerprint")
    @classmethod
    def _strip_apply_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("must not be blank")
        return cleaned

    @field_validator("inventory_fingerprint")
    @classmethod
    def _validate_inventory_fingerprint(cls, value: str) -> str:
        try:
            int(value, 16)
        except ValueError as exc:
            raise ValueError("must be a SHA-256 hex digest") from exc
        return value.lower()


class LibraryCollectionAIStatus(BaseModel):
    status: str
    pending_item_count: int = 0
    model: Optional[str] = None
    last_error: Optional[str] = None
    updated_at: Optional[datetime] = None


class LibraryCollectionAIApplyResponse(BaseModel):
    schema_version: str = "1.0"
    source_id: str
    inventory_fingerprint: str
    collections: List[LocalSourceLibraryCollection] = Field(default_factory=list)
    unclassified_item_count: int = 0
    classification_status: LibraryCollectionAIStatus


class LocalSourceLibrarySource(BaseModel):
    source_db_id: int
    source_id: str
    source_type: str
    title: str
    summary: Optional[str] = None
    cover_url: Optional[str] = None
    library_collections: List[LocalSourceLibraryCollection] = Field(
        default_factory=list
    )
    classification_status: Optional[LibraryCollectionAIStatus] = None
    items: List[LocalSourceLibraryItem] = Field(default_factory=list)
    item_count: int = 0
    items_limit: Optional[int] = None
    items_offset: int = 0
    has_more_items: bool = False


class LocalSourceLibraryResponse(BaseModel):
    schema_version: str = "1.0"
    sources: List[LocalSourceLibrarySource] = Field(default_factory=list)


class ContentIndexStatusResponse(BaseModel):
    schema_version: str = "1.0"
    scope: str
    status: str
    rerun_requested: bool
    generation: int
    started_at: Optional[str] = None
    completed_at: Optional[str] = None
    last_error: Optional[str] = None
    stats: Dict[str, Any] = Field(default_factory=dict)

    @field_validator("started_at", "completed_at", mode="before")
    @classmethod
    def _serialize_datetime(cls, value: Any) -> Any:
        if isinstance(value, datetime):
            return value.isoformat()
        return value


class ContentIndexRefreshResponse(BaseModel):
    schema_version: str = "1.0"
    scope: str
    scopes: List[str] = Field(default_factory=list)
    wait: bool
    results: Dict[str, Any] = Field(default_factory=dict)
