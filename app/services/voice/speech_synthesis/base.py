"""Stable speech-synthesis contracts shared by providers and callers."""

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal, Protocol

VoiceMode = Literal["default", "preset", "reference", "design"]
OutputFormat = Literal["auto", "mp3", "wav", "pcm_s16le"]
ControlName = Literal["instruction", "speaking_rate", "target_duration_ms"]


@dataclass(frozen=True)
class VoiceSelection:
    mode: VoiceMode = "default"
    voice_id: str | None = None
    description: str | None = None


@dataclass(frozen=True)
class SynthesisControls:
    instruction: str | None = None
    speaking_rate: float | None = None
    target_duration_ms: int | None = None


@dataclass(frozen=True)
class SynthesisRequest:
    text: str
    language: str | None
    voice: VoiceSelection
    controls: SynthesisControls
    output_format: OutputFormat = "auto"


@dataclass(frozen=True)
class ReferenceAudio:
    data: bytes
    media_type: str


@dataclass(frozen=True)
class SynthesisCapabilities:
    voice_modes: frozenset[VoiceMode]
    controls: frozenset[ControlName]
    output_formats: frozenset[OutputFormat]
    streams_audio: bool
    accepted_languages: frozenset[str] | None


@dataclass(frozen=True)
class SynthesisAudioInfo:
    media_type: str
    codec: str
    sample_rate_hz: int | None
    channels: int | None
    provider_id: str
    engine_id: str | None
    model_id: str | None
    engine_version: str | None = None
    model_revision: str | None = None
    protocol_version: int | None = None
    queue_wait_ms: int | None = None


@dataclass(frozen=True)
class SynthesisStream:
    info: SynthesisAudioInfo
    chunks: AsyncIterator[bytes]


class SpeechSynthesisAdapter(Protocol):
    provider_id: str

    async def aclose(self) -> None: ...

    async def capabilities(self) -> SynthesisCapabilities: ...

    async def synthesize(
        self,
        request: SynthesisRequest,
        *,
        reference_audio: ReferenceAudio | None = None,
    ) -> SynthesisStream: ...
