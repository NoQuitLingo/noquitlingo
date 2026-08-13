"""Private copies of the V1 wire models for isolated workers.

Workers deliberately do not import the main backend. Compatibility is enforced
by the shared conformance suite instead.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class VoiceSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["default", "preset", "reference", "design"]
    voice_id: str | None = None
    description: str | None = None


class SynthesisControls(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instruction: str | None = None
    speaking_rate: float | None = Field(default=None, gt=0)
    target_duration_ms: int | None = Field(default=None, gt=0)


class SynthesisRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    language: str | None = None
    voice: VoiceSelection
    controls: SynthesisControls
    output_format: Literal["auto", "mp3", "wav", "pcm_s16le"]
