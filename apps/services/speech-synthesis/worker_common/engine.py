"""Engine boundary used by the versioned worker HTTP host."""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal, Protocol

VoiceMode = Literal["default", "preset", "reference", "design"]
ControlName = Literal["instruction", "speaking_rate", "target_duration_ms"]
OutputFormat = Literal["mp3", "wav", "pcm_s16le"]


@dataclass(frozen=True)
class WorkerCapabilities:
    voice_modes: tuple[VoiceMode, ...]
    controls: tuple[ControlName, ...]
    output_formats: tuple[OutputFormat, ...]
    streams_audio: bool
    accepted_languages: tuple[str, ...] | None = None


@dataclass(frozen=True)
class EngineMetadata:
    engine_id: str
    engine_version: str
    model_id: str
    model_revision: str
    capabilities: WorkerCapabilities


@dataclass(frozen=True)
class SynthesisInput:
    text: str
    language: str | None
    voice_mode: VoiceMode
    voice_id: str | None
    voice_description: str | None
    instruction: str | None
    speaking_rate: float | None
    target_duration_ms: int | None
    output_format: OutputFormat
    reference_audio_path: str | None
    reference_media_type: str | None


@dataclass(frozen=True)
class EncodedAudio:
    media_type: str
    sample_rate_hz: int
    channels: int
    chunks: AsyncIterator[bytes]


class SynthesisEngine(Protocol):
    metadata: EngineMetadata

    async def start(self) -> None: ...

    async def close(self) -> None: ...

    async def synthesize(self, request: SynthesisInput) -> EncodedAudio: ...
