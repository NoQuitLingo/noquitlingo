"""Strict, content-free schema for internal Preview diagnostics."""

from datetime import datetime
import math
import re
from typing import ClassVar, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


_TOKEN_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")
_PATH_RE = re.compile(r"^/api/[A-Za-z0-9_./:{}-]{0,155}$")
_ALLOWED_PATHS = {
    "/api/unknown",
    "/api/content/activity",
    "/api/content/asset",
    "/api/content/audiobook/{value}",
    "/api/content/audiobook/{value}/audio",
    "/api/content/audiobook/{value}/progress",
    "/api/content/audiobook/{value}/transcribe",
    "/api/content/bundle",
    "/api/content/continue",
    "/api/content/progress",
    "/api/content/units/epub",
    "/api/content-review/items/{id}",
    "/api/content-review/items/{id}/abandon",
    "/api/content-review/items/{id}/complete",
    "/api/content-review/items/{id}/sessions",
    "/api/content-review/items/{id}/sessions/{id}/progress",
    "/api/content-review/items/{id}/signals",
    "/api/context/id/{id}",
    "/api/context/{value}",
    "/api/context/{value}/extract",
    "/api/context/{value}/progress",
    "/api/contextual-lookup/follow-up",
    "/api/dictionary/sources",
    "/api/dictionary/sources/lookup/{value}",
    "/api/dictionary/sources/{value}/assets/{value}",
    "/api/dictionary/sources/{value}/lookup/{value}",
    "/api/learning/highlight-state",
    "/api/reading-review/items/{id}/sessions",
    "/api/reading-review/queue",
    "/api/reading-review/sessions/{id}/complete",
    "/api/reading-review/sessions/{id}/progress",
    "/api/reading-review/sessions/{id}/signals",
    "/api/sentence-study/detect-collocations",
    "/api/sentence-study/detect-collocations-batch",
    "/api/sentence-study/explain-word",
    "/api/sentence-study/prefetch-collocations",
    "/api/sentence-study/record",
    "/api/sentence-study/review-evidence",
    "/api/sentence-study/simplify",
    "/api/sentence-study/{value}/progress",
    "/api/sentence-study/{value}/study-highlights",
    "/api/settings/preferences",
    "/api/speech-synthesis",
    "/api/study-basket/{value}/{value}",
    "/api/vocabulary/log",
    "/api/vocabulary/logs",
    "/api/vocabulary/logs/{id}",
    "/api/vocabulary/unfamiliar-items",
    "/api/voice/captions/capability",
}


class StrictPreviewDiagnosticModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PreviewDiagnosticEvent(StrictPreviewDiagnosticModel):
    ALLOWED_DIMENSIONS: ClassVar[set[str]] = {
        "anchor_kind",
        "app_state",
        "capture_state",
        "collocation_mode",
        "completion_reason",
        "error_kind",
        "method",
        "network_state",
        "outcome",
        "path",
        "permission_status",
        "phase",
        "platform",
        "socket_state",
        "source_type",
        "status_group",
        "trigger",
    }

    sequence: int = Field(ge=0, le=10_000)
    at_ms: int = Field(ge=0, le=24 * 60 * 60 * 1000)
    name: str = Field(pattern=r"^[a-z][a-z0-9_.-]{0,63}$")
    elapsed_ms: Optional[float] = Field(default=None, ge=0, le=600_000)
    dimensions: Dict[str, str] = Field(default_factory=dict)
    measurements: Dict[str, float | int | bool] = Field(default_factory=dict)

    @field_validator("dimensions")
    @classmethod
    def validate_dimensions(cls, value: Dict[str, str]) -> Dict[str, str]:
        if len(value) > 16:
            raise ValueError("too many diagnostic dimensions")
        normalized: Dict[str, str] = {}
        for key, raw in value.items():
            if key not in cls.ALLOWED_DIMENSIONS:
                raise ValueError(f"unsupported diagnostic dimension: {key}")
            item = str(raw).strip()
            matcher = _PATH_RE if key == "path" else _TOKEN_RE
            if not matcher.fullmatch(item):
                raise ValueError(f"invalid diagnostic dimension value: {key}")
            if key == "path" and item not in _ALLOWED_PATHS:
                raise ValueError("unsupported diagnostic API path")
            normalized[key] = item
        return normalized

    @field_validator("measurements")
    @classmethod
    def validate_measurements(
        cls, value: Dict[str, float | int | bool]
    ) -> Dict[str, float | int | bool]:
        if len(value) > 32:
            raise ValueError("too many diagnostic measurements")
        for key, item in value.items():
            if not re.fullmatch(r"^[a-z][a-z0-9_]{0,47}$", key):
                raise ValueError("invalid diagnostic measurement name")
            if isinstance(item, float) and not math.isfinite(item):
                raise ValueError("diagnostic measurements must be finite")
            if not isinstance(item, bool) and abs(float(item)) > 10**12:
                raise ValueError("diagnostic measurement is out of range")
        return value


class PreviewAppContext(StrictPreviewDiagnosticModel):
    channel: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_.-]+$")
    version: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_.+-]+$")
    build: Optional[str] = Field(
        default=None, max_length=40, pattern=r"^[A-Za-z0-9_.+-]+$"
    )
    runtime_version: Optional[str] = Field(
        default=None, max_length=80, pattern=r"^[A-Za-z0-9_.()+-]+$"
    )


class PreviewDeviceContext(StrictPreviewDiagnosticModel):
    platform: Literal["android", "ios"]
    os_version: str = Field(min_length=1, max_length=40)
    model: Optional[str] = Field(default=None, max_length=80)
    manufacturer: Optional[str] = Field(default=None, max_length=80)
    is_device: Optional[bool] = None


class PreviewViewportContext(StrictPreviewDiagnosticModel):
    width: float = Field(gt=0, le=20_000)
    height: float = Field(gt=0, le=20_000)
    pixel_ratio: float = Field(gt=0, le=20)
    font_scale: float = Field(gt=0, le=10)


class PreviewDiagnosticUpload(StrictPreviewDiagnosticModel):
    schema_version: Literal[1] = 1
    session_id: UUID
    upload_sequence: int = Field(ge=0, le=10_000)
    module: str = Field(min_length=1, max_length=40, pattern=r"^[a-z][a-z0-9_-]*$")
    started_at: datetime
    captured_at: datetime
    subject_hash: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")
    subject_type: str = Field(
        min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_-]*$"
    )
    app: PreviewAppContext
    device: PreviewDeviceContext
    viewport: PreviewViewportContext
    events: List[PreviewDiagnosticEvent] = Field(max_length=200)

    @field_validator("started_at", "captured_at")
    @classmethod
    def validate_aware_instant(cls, value: datetime) -> datetime:
        if value.utcoffset() is None:
            raise ValueError("diagnostic timestamps must include a timezone")
        return value


class PreviewDiagnosticSummary(StrictPreviewDiagnosticModel):
    session_id: UUID
    user_id: int
    module: str
    subject_hash: str
    subject_type: str
    started_at: datetime
    captured_at: datetime
    received_at: datetime
    upload_sequence: int
    event_count: int = Field(ge=0)
    app_version: str
    app_build: Optional[str] = None
    server_release: Optional[str] = None


class PreviewDiagnosticStored(StrictPreviewDiagnosticModel):
    summary: PreviewDiagnosticSummary
    snapshot: PreviewDiagnosticUpload


class PreviewDiagnosticList(StrictPreviewDiagnosticModel):
    sessions: List[PreviewDiagnosticSummary]
