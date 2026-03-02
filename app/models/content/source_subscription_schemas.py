from datetime import datetime
from enum import Enum
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class SourceSubscriptionStatus(str, Enum):
    DRAFT = "draft"
    TESTING = "testing"
    ACTIVE = "active"
    DEGRADED = "degraded"
    DISABLED = "disabled"


class SourceCapability(str, Enum):
    LIST_COLLECTIONS = "list_collections"
    LIST_ITEMS = "list_items"
    SEARCH = "search"
    RESOLVE_RESOURCE = "resolve_resource"
    FETCH_ASSET = "fetch_asset"
    SYNC = "sync"
    HEALTHCHECK = "healthcheck"


class ResourceRef(BaseModel):
    media_type: str
    url: str
    mime: Optional[str] = None
    size: Optional[int] = None
    checksum: Optional[str] = None
    subtitle_refs: List[Dict[str, Any]] = Field(default_factory=list)


class UnifiedBundle(BaseModel):
    id: str
    source_type: str
    title: str
    blocks: List[Dict[str, Any]] = Field(default_factory=list)
    sentences: List[Dict[str, Any]] = Field(default_factory=list)
    metadata: Dict[str, Any] = Field(default_factory=dict)
    assets: List[Dict[str, Any]] = Field(default_factory=list)
    audio_url: Optional[str] = None
    full_text: Optional[str] = None


class ContentItem(BaseModel):
    item_id: str
    title: str
    kind: str
    hints: Dict[str, Any] = Field(default_factory=dict)
    resource: Optional[ResourceRef] = None
    bundle: Optional[UnifiedBundle] = None


class SourceDefinitionReleaseRef(BaseModel):
    version: str
    distribution: str = "manifest-only"
    manifest_url: Optional[str] = None
    package_url: Optional[str] = None
    checksum_sha256: Optional[str] = None
    signature_url: Optional[str] = None
    signature: Optional[str] = None
    published_at: Optional[datetime] = None
    is_revoked: bool = False


class SourceDefinitionDiscoverItem(BaseModel):
    source_definition_id: str
    name: str
    description: Optional[str] = None
    repo: Optional[str] = None
    is_official: bool = False
    capabilities: List[str] = Field(default_factory=list)
    latest_release: Optional[SourceDefinitionReleaseRef] = None
    definition_version: Optional[str] = None


class SourceDefinitionDiscoverResponse(BaseModel):
    version: int = 1
    sources: List[SourceDefinitionDiscoverItem] = Field(default_factory=list)


class UpsertSourceDefinitionRequest(BaseModel):
    source_definition_id: str
    version: Optional[str] = None


class UpsertSourceDefinitionResponse(BaseModel):
    source_definition_id: str
    definition_version: str
    capabilities: List[str] = Field(default_factory=list)


class SourceDefinitionItem(BaseModel):
    source_definition_id: str
    name: str
    version: str
    capabilities: List[str] = Field(default_factory=list)
    is_official: bool = False


class SourceDefinitionListResponse(BaseModel):
    items: List[SourceDefinitionItem] = Field(default_factory=list)


class CreateSourceRequest(BaseModel):
    source_definition_id: str
    display_name: str
    config: Dict[str, Any] = Field(default_factory=dict)
    definition_version: Optional[str] = None
    sync_policy: Dict[str, Any] = Field(default_factory=dict)


class SourceSyncStateView(BaseModel):
    last_sync_at: Optional[datetime] = None
    last_success_at: Optional[datetime] = None
    last_error_code: Optional[str] = None
    last_error_message: Optional[str] = None
    stats: Dict[str, Any] = Field(default_factory=dict)


class SourceSubscriptionView(BaseModel):
    id: str
    source_definition_id: str
    definition_version: str
    display_name: str
    status: SourceSubscriptionStatus
    health: Dict[str, Any] = Field(default_factory=dict)
    sync_policy: Dict[str, Any] = Field(default_factory=dict)
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    sync_state: Optional[SourceSyncStateView] = None


class SourceListResponse(BaseModel):
    items: List[SourceSubscriptionView] = Field(default_factory=list)


class SourceActionResponse(BaseModel):
    source_id: str
    status: SourceSubscriptionStatus
    detail: str


class ResolveRequest(BaseModel):
    item_id: str
    resource: Optional[ResourceRef] = None
    options: Dict[str, Any] = Field(default_factory=dict)


class ResolveResponse(BaseModel):
    bundle: UnifiedBundle
