"""Versioned wire models for NoQuitLingo speech-synthesis workers."""

from typing import Literal

from pydantic import BaseModel, ConfigDict

from .base import (
    ControlName,
    OutputFormat,
    SynthesisRequest,
    VoiceMode,
)

WORKER_PROTOCOL_VERSION = 1


class WorkerCapabilities(BaseModel):
    model_config = ConfigDict(extra="forbid")

    voice_modes: list[VoiceMode]
    controls: list[ControlName]
    output_formats: list[OutputFormat]
    streams_audio: bool
    accepted_languages: list[str] | None = None


class WorkerReadiness(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ready", "starting", "unavailable"]
    protocol_version: int
    engine_id: str
    engine_version: str
    model_id: str
    model_revision: str
    capabilities: WorkerCapabilities


class WorkerVoiceSelection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: VoiceMode
    voice_id: str | None = None
    description: str | None = None


class WorkerSynthesisControls(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instruction: str | None = None
    speaking_rate: float | None = None
    target_duration_ms: int | None = None


class WorkerSynthesisRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str
    language: str | None = None
    voice: WorkerVoiceSelection
    controls: WorkerSynthesisControls
    output_format: OutputFormat

    @classmethod
    def from_domain(cls, request: SynthesisRequest) -> "WorkerSynthesisRequest":
        return cls(
            text=request.text,
            language=request.language,
            voice=WorkerVoiceSelection(
                mode=request.voice.mode,
                voice_id=request.voice.voice_id,
                description=request.voice.description,
            ),
            controls=WorkerSynthesisControls(
                instruction=request.controls.instruction,
                speaking_rate=request.controls.speaking_rate,
                target_duration_ms=request.controls.target_duration_ms,
            ),
            output_format=request.output_format,
        )
