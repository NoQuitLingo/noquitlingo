from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.language_core import LearningLanguage, normalize_tag, resolve_language_context

from app.models.content.podcast_recent_schemas import PodcastRecentSegment
from app.models.content.transcript_timing import TranscriptTimedSpan, read_timed_spans


PodcastEvidenceKind = Literal[
    "manual_clip",
    "unclear",
    "lookup",
    "bookmark",
    "replay",
    "slow_playback",
    "subtitle_reveal",
    "repeated_replay",
    "practice_loop",
]


class PodcastReviewScopeOwner(BaseModel):
    session_id: int
    queue_kind: Literal["new", "due"]
    scope_key: str


class PodcastReviewEvidenceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    learning_language: LearningLanguage
    transcript_revision: str | None = Field(default=None, min_length=1, max_length=160)
    session_key: str = Field(min_length=1, max_length=200)
    evidence_key: str = Field(min_length=1, max_length=300)
    kind: PodcastEvidenceKind
    observed_at: datetime | None = None
    position_seconds: float | None = Field(default=None, ge=0)
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, ge=0)
    sentence_index: int | None = Field(default=None, ge=0)
    sentence_text: str | None = Field(default=None, max_length=4000)
    occurrence_count: int = Field(default=1, ge=1, le=1000)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_location(self) -> "PodcastReviewEvidenceInput":
        if self.kind == "manual_clip" and self.position_seconds is None:
            raise ValueError("manual_clip evidence requires position_seconds")
        if (
            self.kind in {"subtitle_reveal", "repeated_replay"}
            and self.sentence_index is None
        ):
            raise ValueError(f"{self.kind} evidence requires sentence_index")
        if self.kind == "repeated_replay" and self.occurrence_count < 3:
            raise ValueError("repeated_replay evidence requires at least three returns")
        if self.kind == "practice_loop" and (
            self.start_seconds is None or self.end_seconds is None
        ):
            raise ValueError("practice_loop evidence requires a time range")
        if (
            self.start_seconds is not None
            and self.end_seconds is not None
            and self.end_seconds <= self.start_seconds
        ):
            raise ValueError("end_seconds must be after start_seconds")
        return self


class PodcastReviewEvidenceResponse(PodcastReviewEvidenceInput):
    id: int
    episode_id: int


class PodcastClipPlanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    learning_language: LearningLanguage
    transcript_revision: str | None = Field(default=None, min_length=1, max_length=160)
    session_key: str = Field(min_length=1, max_length=200)
    coverage: int = Field(default=1, ge=0, le=3)
    audio_duration_seconds: float | None = Field(default=None, gt=0)
    observations: list[PodcastReviewEvidenceInput] = Field(default_factory=list)


class PodcastClipCandidateResponse(BaseModel):
    candidate_key: str
    start_seconds: float
    end_seconds: float
    transcript: str
    previous_context: str | None = None
    next_context: str | None = None
    reasons: list[str]
    score: float
    is_manual: bool
    minimum_coverage: int | None = Field(default=None, ge=0, le=3)


class PodcastClipPlanResponse(BaseModel):
    learning_language: LearningLanguage
    transcript_revision: str | None = None
    id: int
    episode_id: int
    session_key: str
    batch_number: int
    revision: int
    status: Literal["draft", "confirmed"]
    coverage: int
    coverage_label: str
    candidate_count: int
    selected_count: int
    manual_count: int
    estimated_minutes: int
    algorithm_version: str
    candidates: list[PodcastClipCandidateResponse]
    pending_clips: list[PodcastReviewClipResponse] = Field(default_factory=list)
    created_at: datetime
    confirmed_at: datetime | None = None


class PodcastClipPlanConfirmRequest(BaseModel):
    coverage: int = Field(ge=0, le=3)
    plan_revision: int = Field(ge=1)
    idempotency_key: str = Field(min_length=1, max_length=200)
    selected_candidate_keys: list[str] = Field(min_length=1, max_length=1000)


class PodcastRecentClipRequest(PodcastRecentSegment):
    learning_language: LearningLanguage
    content_language: str = Field(min_length=2, max_length=63)
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    timed_spans: list[TranscriptTimedSpan] | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def validate_clip_timing(self) -> "PodcastRecentClipRequest":
        if (
            normalize_tag(self.content_language) != self.content_language
            or resolve_language_context(self.content_language).learning_language
            != self.learning_language
        ):
            raise ValueError("Invalid Podcast Clip language")
        if (
            self.timed_spans is not None
            and read_timed_spans(
                self.timed_spans,
                self.transcript,
                # Recent ASR uses the prepared WAV clock, which can differ from
                # the nominal source window after tempo restoration.
                end_ms=15_500,
            )
            is None
        ):
            raise ValueError("Timed spans must fit the Clip transcript and audio")
        return self


class PodcastReviewClipResponse(BaseModel):
    learning_language: LearningLanguage
    transcript_revision: str | None = None
    id: int
    episode_id: int
    candidate_key: str
    title: str
    source_title: str | None = None
    start_seconds: float
    end_seconds: float
    duration_seconds: float
    transcript: str
    timed_spans: list[TranscriptTimedSpan] | None = None
    previous_context: str | None = None
    next_context: str | None = None
    reasons: list[str]
    is_manual: bool
    status: Literal["awaiting_upload", "ready_new", "scheduled", "upload_failed"]
    upload_error: str | None = None
    asset_id: int | None = None
    asset_sha256: str | None = None
    source_sha256: str | None = None
    asset_url: str | None = None


class PodcastReviewInventoryResponse(BaseModel):
    due_count: int
    new_count: int
    pending_sync_count: int
    upload_failed_count: int
    next_due_at: datetime | None = None
    first_due_clip: PodcastReviewClipResponse | None = None
    first_new_clip: PodcastReviewClipResponse | None = None


class PodcastReviewSessionCreateRequest(BaseModel):
    queue_kind: Literal["new", "due"]
    limit: int = Field(default=20, ge=1, le=100)
    episode_id: int | None = Field(default=None, gt=0)
    preferred_clip_id: int | None = Field(default=None, gt=0)


class PodcastReviewSessionItemResponse(BaseModel):
    id: int
    position: int
    status: Literal["pending", "answered"]
    clip: PodcastReviewClipResponse


class PodcastReviewSessionResponse(BaseModel):
    id: int
    queue_kind: Literal["new", "due"]
    scope_key: str = "global"
    status: Literal["active", "completed"]
    started_at: datetime
    completed_at: datetime | None = None
    current_position: int
    total_count: int
    items: list[PodcastReviewSessionItemResponse]


class PodcastReviewAnswerRequest(BaseModel):
    outcome: Literal["understood", "still_unclear"]
    assistance: dict[str, bool] = Field(default_factory=dict)


class PodcastReviewAnswerResponse(BaseModel):
    answer_id: int
    review_item_id: int
    transition_id: int
    rating: Literal["Again", "Hard", "Good", "Easy"]
    answered_at: datetime
    next_due_at: datetime
    session: PodcastReviewSessionResponse


class PodcastReviewAssetUploadResponse(BaseModel):
    clip: PodcastReviewClipResponse
    reused: bool


class PodcastClipPlanConfirmResponse(BaseModel):
    plan: PodcastClipPlanResponse
    clips: list[PodcastReviewClipResponse]
