from enum import Enum
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from datetime import date, datetime
from typing import Literal, Optional, List, Dict, Any

from app.content_contracts.pdf_load_policy import PdfLoadPolicy


class SourceType(str, Enum):
    EPUB = "epub"
    PDF = "pdf"
    PODCAST = "podcast"
    RSS = "rss"
    PLAIN_TEXT = "plain_text"
    AUDIOBOOK = "audiobook"
    COMIC = "comic"


class ContentAnchor(BaseModel):
    kind: Literal["sentence", "page"]
    index: int = Field(ge=0)


class ContentProgressRequest(BaseModel):
    source_type: Literal["epub", "comic", "pdf", "plain_text"]
    source_id: str
    document_revision: str | None = None
    anchor: ContentAnchor


class ContentProgressResponse(BaseModel):
    source_type: str
    source_id: str
    document_revision: str | None = None
    anchor: Optional[ContentAnchor] = None
    updated_at: Optional[datetime] = None
    is_completed: bool = False
    completed_at: Optional[datetime] = None
    progress_version: str | None = None


class PageProgressSyncRequest(BaseModel):
    """A device bookmark and the server version observed before it was edited."""

    model_config = ConfigDict(extra="forbid")
    source_type: Literal["comic", "pdf"]
    source_id: str = Field(min_length=1, max_length=2048)
    document_revision: str = Field(pattern=r"^sha256:[a-f0-9]{64}$")
    anchor: ContentAnchor
    progress_version: str = Field(pattern=r"^[a-f0-9]{64}$")
    is_completed: bool = False

    @model_validator(mode="after")
    def require_page(self):
        if self.anchor.kind != "page":
            raise ValueError("Page progress requires a page anchor")
        return self


class ReadingProgressResolutionResponse(BaseModel):
    """A live, read-only mapping of a pending cursor, not permission to replay it."""

    requested_source_id: str
    source_type: Literal["epub", "plain_text"]
    source_id: str
    anchor: ContentAnchor
    total: int = Field(gt=0)
    document_revision: str | None = None
    content_version: str = Field(pattern=r"^[a-f0-9]{64}$")
    progress_version: str = Field(pattern=r"^[a-f0-9]{64}$")
    progress: ContentProgressResponse


class ReadingProgressReplayRequest(BaseModel):
    """Original pending coordinates and the frozen compare basis, never a rating."""

    source_type: Literal["epub", "plain_text"]
    source_id: str = Field(min_length=1, max_length=2048)
    anchor: ContentAnchor
    content_version: str = Field(pattern=r"^[a-f0-9]{64}$")
    progress_version: str = Field(pattern=r"^[a-f0-9]{64}$")
    document_revision: str | None = Field(default=None, max_length=256)
    is_completed: bool | None = None


class ReadingChapterCompletionRequest(BaseModel):
    """Set an EPUB chapter's finished status without updating the reading position."""

    model_config = ConfigDict(extra="forbid")
    source_id: str = Field(min_length=1, max_length=2048)
    document_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    # Locates the rendered chapter in this revision; never written as a cursor.
    anchor: ContentAnchor
    # Only the completion written by that action can be undone.
    undo_completed_at: AwareDatetime | None = None


class ContentActivityRequest(BaseModel):
    event_id: str | None = Field(
        default=None, min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9:_\-]+$"
    )
    source_type: Literal["epub", "comic", "pdf", "plain_text", "youtube"]
    source_id: str
    mode: Literal["reading", "sentence_study", "youtube"]
    local_date: date
    active_seconds_delta: int = Field(gt=0, le=300)
    anchor: Optional[ContentAnchor] = None
    # Local-first Reading owns its cursor through conditional replay, not stats.
    update_resume: bool | None = None
    document_revision: str | None = Field(default=None, max_length=256)


class ContentOcrTarget(BaseModel):
    kind: Literal[
        "page",
        "image_block",
        "image_asset",
        "fixed_layout_page",
        "client_capture",
    ]
    id: str
    index: Optional[int] = Field(default=None, ge=0)
    label: Optional[str] = None


class ContentOcrScanRequest(BaseModel):
    source_id: str
    document_revision: Optional[str] = None
    target: ContentOcrTarget
    trigger: Literal["manual_current_target"] = "manual_current_target"
    force: bool = False


class ContentOcrBBox(BaseModel):
    x: float = Field(ge=0)
    y: float = Field(ge=0)
    width: float = Field(gt=0)
    height: float = Field(gt=0)


class ContentOcrWord(BaseModel):
    id: str
    text: str
    bbox: Optional[ContentOcrBBox] = None
    polygon: List[List[float]] = Field(default_factory=list)
    confidence: Optional[float] = Field(default=None, ge=0, le=1)
    geometry_quality: Literal["provider", "estimated", "untrusted", "none"] = "none"
    geometry_source: Literal[
        "word_detector",
        "recognizer_derived_word",
        "estimated_from_line",
        "none",
    ] = "none"


class ContentOcrLine(BaseModel):
    id: str
    text: str
    reading_order: int = Field(ge=0)
    bbox: Optional[ContentOcrBBox] = None
    polygon: List[List[float]] = Field(default_factory=list)
    confidence: Optional[float] = Field(default=None, ge=0, le=1)
    geometry_quality: Literal["provider", "estimated", "untrusted", "none"] = "none"
    geometry_source: Literal[
        "line_detector",
        "layout_block",
        "estimated_from_line",
        "none",
    ] = "none"
    words: List[ContentOcrWord] = Field(default_factory=list)


class ContentOcrRegion(BaseModel):
    id: str
    text: str
    reading_order: int = Field(ge=0)
    reading_order_path: List[int] = Field(default_factory=list)
    bbox: Optional[ContentOcrBBox] = None
    polygon: List[List[float]] = Field(default_factory=list)
    confidence: Optional[float] = Field(default=None, ge=0, le=1)
    detection_confidence: Optional[float] = Field(default=None, ge=0, le=1)
    recognition_confidence: Optional[float] = Field(default=None, ge=0, le=1)
    recognition_quality: Literal["provider", "normalized", "unknown"] = "provider"
    geometry_quality: Literal["provider", "estimated", "untrusted", "none"] = "none"
    geometry_source: Literal[
        "line_detector",
        "layout_block",
        "word_detector",
        "recognizer_derived_word",
        "estimated_from_line",
        "none",
    ] = "none"
    provider_granularity: Literal["region", "line", "word", "text"] = "line"
    interaction_granularity: Literal[
        "region_token_chooser",
        "line_token_chooser",
        "direct_word",
        "text_only",
    ] = "region_token_chooser"
    text_consistency: Literal["normalized", "provider_inconsistent", "unknown"] = (
        "normalized"
    )
    lines: List[ContentOcrLine] = Field(default_factory=list)
    words: List[ContentOcrWord] = Field(default_factory=list)


class ContentOcrTriggerPolicy(BaseModel):
    default: Literal[
        "manual_current_target",
        "on_overlay_enabled",
        "prefetch_adjacent",
        "manual_item_batch",
    ] = "manual_current_target"
    allowed: List[
        Literal[
            "manual_current_target",
            "on_overlay_enabled",
            "prefetch_adjacent",
            "manual_item_batch",
        ]
    ] = Field(default_factory=lambda: ["manual_current_target"])
    phase2_allowed: List[Literal["manual_item_batch"]] = Field(default_factory=list)


class ContentOcrDiagnostics(BaseModel):
    latency_ms: Optional[int] = Field(default=None, ge=0)
    dropped_invalid_region_count: int = Field(default=0, ge=0)
    truncated: bool = False


class ContentOcrResult(BaseModel):
    source_type: str
    source_id: str
    document_revision: Optional[str] = None
    target: ContentOcrTarget
    status: Literal["ready", "no_text"] = "ready"
    image_width: int = Field(gt=0)
    image_height: int = Field(gt=0)
    schema_version: Literal["content-ocr-v1"] = "content-ocr-v1"
    engine_signature: str
    normalization_signature: str
    generated_at: datetime
    presentation_profile: Literal[
        "image_overlay",
        "token_chooser_only",
        "text_layer",
        "capture_overlay",
        "debug_overlay",
    ] = "image_overlay"
    trigger_policy: ContentOcrTriggerPolicy = Field(
        default_factory=ContentOcrTriggerPolicy
    )
    source_context: Optional[Dict[str, Any]] = None
    coordinate_space: Literal[
        "original_image_pixels", "preprocessed_image_pixels", "unknown"
    ] = "original_image_pixels"
    coordinate_origin: Literal["top_left"] = "top_left"
    coordinate_unit: Literal["pixel", "relative", "unknown"] = "pixel"
    geometry_backprojected: bool = True
    preprocessing_applied: List[str] = Field(default_factory=list)
    transform_history: List[str] = Field(default_factory=lambda: ["none"])
    diagnostics: ContentOcrDiagnostics = Field(default_factory=ContentOcrDiagnostics)
    regions: List[ContentOcrRegion] = Field(default_factory=list)


class ContentOcrResponse(BaseModel):
    status: Literal[
        "missing",
        "queued",
        "scanning",
        "ready",
        "no_text",
        "failed",
        "unavailable",
    ]
    source_id: str
    target: ContentOcrTarget
    result: Optional[ContentOcrResult] = None
    job_id: Optional[str] = None
    error_code: Optional[str] = None
    retry_eligible: bool = False

    @model_validator(mode="after")
    def _validate_result_for_status(self) -> "ContentOcrResponse":
        if self.status == "ready" and self.result is None:
            raise ValueError("ready OCR responses require a result")
        return self


class ContentOcrCapability(BaseModel):
    comic_item_jobs: bool


class ContentOcrJobCreateRequest(BaseModel):
    source_id: str
    scope: Literal["item"] = "item"
    trigger: Literal["manual_item_batch"] = "manual_item_batch"
    force: bool = False


class ContentOcrJobResponse(BaseModel):
    schema_version: str = "1.0"
    job_id: int
    source_id: str
    document_revision: Optional[str] = None
    source_type: Literal["comic"] = "comic"
    scope: Literal["item"] = "item"
    trigger: Literal["manual_item_batch"] = "manual_item_batch"
    status: Literal["queued", "processing", "completed", "failed", "cancelled"]
    total_targets: int = Field(default=0, ge=0)
    processed_targets: int = Field(default=0, ge=0)
    ready_targets: int = Field(default=0, ge=0)
    no_text_targets: int = Field(default=0, ge=0)
    failed_targets: int = Field(default=0, ge=0)
    progress_percent: float = 0.0
    force_rescan: bool = False
    last_error: Optional[str] = None
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    @model_validator(mode="after")
    def _derive_progress_percent(self) -> "ContentOcrJobResponse":
        if self.total_targets > 0:
            percent = (self.processed_targets / self.total_targets) * 100
            self.progress_percent = max(0.0, min(100.0, round(percent, 1)))
        return self


class ContentOcrJobStatusResponse(BaseModel):
    schema_version: str = "1.0"
    job: Optional[ContentOcrJobResponse] = None


class BlockType(str, Enum):
    """Content block types for structured EPUB parsing."""

    PARAGRAPH = "paragraph"
    IMAGE = "image"
    HEADING = "heading"
    SUBTITLE = "subtitle"
    HORIZONTAL_RULE = "horizontal_rule"
    AUDIO_SEGMENT = "audio_segment"


class ListKind(str, Enum):
    """Presentation semantics retained from an EPUB list item."""

    UNORDERED = "unordered"
    ORDERED = "ordered"


class ContentInlineSpan(BaseModel):
    """A semantic range inside normalized block text."""

    kind: str
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    attributes: Dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _validate_range(self) -> "ContentInlineSpan":
        if self.end < self.start:
            raise ValueError("inline span end must not precede start")
        return self


class ContentSentenceSpan(BaseModel):
    """A sentence range inside normalized block text."""

    start: int = Field(ge=0)
    end: int = Field(ge=0)

    @model_validator(mode="after")
    def _validate_range(self) -> "ContentSentenceSpan":
        if self.end < self.start:
            raise ValueError("sentence span end must not precede start")
        return self


class ContentBlock(BaseModel):
    """
    A single content block in an article.
    Preserves DOM order for accurate rendering.
    """

    type: BlockType

    # Stable reader anchors (optional/additive for frontend compatibility)
    block_id: Optional[str] = None
    anchor_id: Optional[str] = None
    source_fragment: Optional[str] = None
    page_index: Optional[int] = None
    image_width: Optional[int] = None
    image_height: Optional[int] = None

    # For PARAGRAPH/HEADING/SUBTITLE
    text: Optional[str] = None
    sentences: List[str] = Field(default_factory=list)
    sentence_spans: List[ContentSentenceSpan] = Field(default_factory=list)
    inline_spans: List[ContentInlineSpan] = Field(default_factory=list)
    semantic_role: Optional[str] = None
    white_space: Literal["normal", "pre"] = "normal"
    first_line_indent_em: Optional[float] = Field(
        default=None, ge=0, le=4, allow_inf_nan=False
    )
    text_align: Optional[
        Literal["start", "end", "left", "right", "center", "justify"]
    ] = None

    # Optional list presentation for paragraph blocks
    list_kind: Optional[ListKind] = None
    list_level: Optional[int] = None
    list_index: Optional[int] = None

    # For IMAGE
    image_path: Optional[str] = None
    alt: Optional[str] = None
    caption: Optional[str] = None

    # For HEADING (1=h1, 2=h2, etc.)
    level: Optional[int] = None

    # For AUDIO_SEGMENT (Audiobook subtitle sync)
    start_time: Optional[float] = None  # seconds
    end_time: Optional[float] = None  # seconds


class ContentImage(BaseModel):
    """
    内容中的图片。
    Represents an image within the content.
    """

    path: str  # Image path within EPUB/source
    sentence_index: int  # Index of the sentence AFTER which this image appears
    alt: Optional[str] = None  # Alt text
    caption: Optional[str] = None  # Figure caption if present


class ContentSentence(BaseModel):
    """
    单个可学习的句子单元。
    Represents a single learnable sentence unit.
    """

    text: str  # 句子原文
    translation: Optional[str] = None  # 翻译
    audio_url: Optional[str] = None  # 句子级音频 (Podcast 片段)
    start_time: Optional[float] = None  # 音频起始时间戳 (秒)
    end_time: Optional[float] = None  # 音频结束时间戳


class ContentCapabilities(BaseModel):
    has_catalog: bool = False
    has_units: bool = False
    has_text: bool = False
    has_segments: bool = False
    has_audio: bool = False
    has_images: bool = False
    has_timeline: bool = False
    has_region_alignment: bool = False
    supports_tts_fallback: bool = False
    supports_highlight: bool = False
    supports_sentence_study: bool = False


class ContentBundle(BaseModel):
    """
    统一内容包 - 所有 Content Provider 的标准输出格式。
    Unified content bundle - Standard output format for all Content Providers.
    """

    id: str  # 唯一 ID (Token/Hash)
    source_type: SourceType  # 来源类型
    title: str  # 标题

    # Content - at least one should be populated
    blocks: List[ContentBlock] = []  # 有序内容块 (EPUB uses this)
    sentences: List[ContentSentence] = []  # 句子列表 (Podcast/RSS uses this)

    # Optional fields - Provider-dependent
    language: str = "und"  # Only a lookup may apply the account default.
    audio_url: Optional[str] = None  # 整体音频 URL (Podcast/Audiobook)
    thumbnail_url: Optional[str] = None  # 封面图
    published_at: Optional[datetime] = None  # 发布时间
    full_text: Optional[str] = None  # 完整原文 (用于 EPUB 等长文本)
    source_url: Optional[str] = None  # 原始内容链接 (RSS Link / YT URL)
    metadata: Dict[str, Any] = {}  # 扩展元数据 (作者, 时长, tag等)
    images: List[ContentImage] = []  # 内容中的图片列表 (legacy, deprecated)


class CollocationBootstrapCollocation(BaseModel):
    """A normalized cached collocation included in a Reading bundle snapshot."""

    model_config = ConfigDict(extra="allow")

    text: str
    start_word_idx: int = Field(ge=0)
    end_word_idx: int = Field(ge=0)
    reasoning: Optional[str] = None
    key_word: Optional[str] = None
    difficulty: Literal[1, 2, 3] = 2
    confidence: Optional[float] = Field(
        default=None,
        ge=0,
        le=1,
    )


class CollocationBootstrapEntry(BaseModel):
    sentence_index: int = Field(ge=0)
    collocations: List[CollocationBootstrapCollocation] = Field(default_factory=list)


class CollocationBootstrapSnapshot(BaseModel):
    anchor_index: int = Field(ge=0)
    anchor_source: Literal["client_hint", "server_resume", "start"]
    start_index: int = Field(ge=0)
    end_index: int = Field(ge=0)
    requested_sentence_count: int = Field(ge=0)
    cache_hit_count: int = Field(ge=0)
    cache_miss_count: int = Field(ge=0)
    entries: List[CollocationBootstrapEntry] = Field(default_factory=list)


class ReaderBootstrapNavigationItem(BaseModel):
    source_id: str
    title: str


class ReaderBootstrapNavigation(BaseModel):
    previous: Optional[ReaderBootstrapNavigationItem] = None
    next: Optional[ReaderBootstrapNavigationItem] = None


class ReaderBootstrapLookupSummary(BaseModel):
    count: int = Field(ge=0)
    capped: bool = False


class ReaderBootstrapRevisions(BaseModel):
    core: str
    study: str


class ReaderBootstrap(BaseModel):
    schema_version: Literal[1] = 1
    navigation: ReaderBootstrapNavigation
    lookup: ReaderBootstrapLookupSummary
    revisions: ReaderBootstrapRevisions


class ContentBundleResponseSentence(BaseModel):
    model_config = ConfigDict(extra="allow")

    text: Optional[str] = None


class ContentBundleResponseBlock(BaseModel):
    model_config = ConfigDict(extra="allow")

    type: Optional[str] = None
    sentences: Optional[List[str]] = None


class ContentBundleResponseCapabilities(BaseModel):
    model_config = ConfigDict(extra="allow")

    supports_sentence_study: Optional[bool] = None


class ContentBundleResponseMetadata(BaseModel):
    model_config = ConfigDict(extra="allow")

    content_language: str = "und"
    raw_language_tag: str | None = None
    language_source: Literal["metadata", "sample", "parent", "unknown"] = "unknown"
    language_revision: str | None = None
    language_rule_version: int | None = None
    processor_version: int | None = None
    capabilities: Optional[ContentBundleResponseCapabilities] = None
    pdf_load_policy: PdfLoadPolicy | None = None


class ContentBundleResponse(BaseModel):
    """Extensible bundle envelope with typed per-request decorations."""

    model_config = ConfigDict(extra="allow")

    id: Optional[str | int] = None
    source_id: Optional[str] = None
    source_type: Optional[str] = None
    title: Optional[str] = None
    full_text: Optional[str] = None
    sentence_count: Optional[int] = Field(
        default=None,
        ge=0,
    )
    sentences: Optional[List[str | ContentBundleResponseSentence]] = None
    blocks: Optional[List[ContentBundleResponseBlock]] = None
    capabilities: Optional[ContentBundleResponseCapabilities] = None
    metadata: Optional[ContentBundleResponseMetadata] = None
    collocation_bootstrap: Optional[CollocationBootstrapSnapshot] = None
    reader_bootstrap: Optional[ReaderBootstrap] = None
