"""Strict, content-free schema for temporary Preview Reading diagnostics."""

from datetime import datetime
import math
import re
from typing import ClassVar, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, field_validator


_TOKEN_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")
_PATH_RE = re.compile(r"^/api/[A-Za-z0-9_./:{}-]{0,155}$")


class ReadingPreviewDiagnosticEvent(BaseModel):
    ALLOWED_DIMENSIONS: ClassVar[set[str]] = {
        "anchor_kind",
        "app_state",
        "collocation_mode",
        "error_kind",
        "method",
        "network_state",
        "outcome",
        "path",
        "phase",
        "platform",
        "request_id",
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


class ReadingPreviewAppContext(BaseModel):
    channel: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_.-]+$")
    version: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_.+-]+$")
    build: Optional[str] = Field(
        default=None, max_length=40, pattern=r"^[A-Za-z0-9_.+-]+$"
    )
    runtime_version: Optional[str] = Field(
        default=None, max_length=80, pattern=r"^[A-Za-z0-9_.()+-]+$"
    )


class ReadingPreviewDeviceContext(BaseModel):
    platform: Literal["android", "ios"]
    os_version: str = Field(min_length=1, max_length=40)
    model: Optional[str] = Field(default=None, max_length=80)
    manufacturer: Optional[str] = Field(default=None, max_length=80)
    is_device: Optional[bool] = None


class ReadingPreviewViewportContext(BaseModel):
    width: float = Field(gt=0, le=20_000)
    height: float = Field(gt=0, le=20_000)
    pixel_ratio: float = Field(gt=0, le=20)
    font_scale: float = Field(gt=0, le=10)


class ReadingPreviewDiagnosticUpload(BaseModel):
    schema_version: Literal[1] = 1
    session_id: UUID
    upload_sequence: int = Field(ge=0, le=10_000)
    started_at: datetime
    captured_at: datetime
    source_hash: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")
    source_type: str = Field(min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9_-]*$")
    app: ReadingPreviewAppContext
    device: ReadingPreviewDeviceContext
    viewport: ReadingPreviewViewportContext
    events: List[ReadingPreviewDiagnosticEvent] = Field(max_length=200)


class ReadingPreviewDiagnosticSummary(BaseModel):
    session_id: UUID
    user_id: int
    source_hash: str
    source_type: str
    started_at: datetime
    captured_at: datetime
    received_at: datetime
    upload_sequence: int
    event_count: int = Field(ge=0)
    app_version: str
    app_build: Optional[str] = None
    server_release: Optional[str] = None


class ReadingPreviewDiagnosticStored(BaseModel):
    summary: ReadingPreviewDiagnosticSummary
    snapshot: ReadingPreviewDiagnosticUpload


class ReadingPreviewDiagnosticList(BaseModel):
    sessions: List[ReadingPreviewDiagnosticSummary]
