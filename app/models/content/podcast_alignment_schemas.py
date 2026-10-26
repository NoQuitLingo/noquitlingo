"""Ephemeral alignment of a played audio window; never a transcript publication."""

import base64
import binascii
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class PodcastAlignmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    transcript_revision: str = Field(min_length=1, max_length=128)
    # Headerless PCM16 little-endian, mono, 16 kHz; no URL or local path input.
    pcm_base64: str = Field(min_length=1, max_length=2_560_000)
    media_start_seconds: float = Field(ge=0, le=604_800)
    media_end_seconds: float = Field(gt=0, le=604_800)

    @model_validator(mode="after")
    def validate_window(self) -> Self:
        try:
            pcm = base64.b64decode(self.pcm_base64, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValueError("Invalid PCM encoding") from exc
        duration = len(pcm) / 32_000
        media_duration = self.media_end_seconds - self.media_start_seconds
        # Native pre-speed PCM is 1:1. Web Audio is post-speed and carries the
        # source-time interval so timestamps can be mapped, not blindly added.
        if (
            len(pcm) % 2
            or not 5 <= duration <= 60
            or not 14.8 <= media_duration <= 30.1
            or not 0.5 <= media_duration / duration <= 3
        ):
            raise ValueError("Invalid audio window")
        return self


AlignmentStatus = Literal[
    "matched",
    "insufficient_speech",
    "no_match",
    "ambiguous_text",
    "insufficient_timing_anchors",
    "inconsistent_timing",
    "invalid_timing",
    "transcript_changed",
    "transcript_unavailable",
]


class PodcastAlignmentResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    status: AlignmentStatus
    transcript_revision: str
    # Only a matched result contains an applicable offset. Positive means that
    # subtitles should appear later: audio_time = transcript_time + offset.
    offset_seconds: float | None = None
    media_start_seconds: float
    media_end_seconds: float


class PodcastAlignmentCapability(BaseModel):
    available: bool
    window_seconds: Literal[15] = 15
    max_window_seconds: Literal[30] = 30
