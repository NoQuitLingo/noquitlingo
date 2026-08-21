"""Typed contracts for incremental-text, canonical-audio synthesis."""

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from enum import StrEnum
from typing import Protocol, TypeAlias

from app.services.voice.shared.profiles import ProviderSessionMetadata, SafeVoiceProfile


class QwenRegion(StrEnum):
    CHINA = "china"
    INTERNATIONAL = "international"


@dataclass(frozen=True)
class QwenTTSRealtimeSettings:
    region: QwenRegion
    workspace_id: str | None
    model: str
    voice: str
    instructions: str | None = None
    optimize_instructions: bool = False

    def __post_init__(self) -> None:
        if not self.model.strip() or not self.voice.strip():
            raise ValueError("Qwen model and voice must be configured")
        if self.workspace_id is not None and not self.workspace_id.strip():
            raise ValueError("Qwen workspace ID cannot be blank")


DEEPGRAM_FLUX_SPEEDS = frozenset({0.85, 0.9, 0.95, 1.0, 1.05, 1.1, 1.15})


@dataclass(frozen=True)
class DeepgramFluxTTSSettings:
    model: str
    sample_rate_hz: int = 24_000
    speed: float = 1.0
    expressivity: int = 0

    def __post_init__(self) -> None:
        if not self.model.strip().lower().startswith("flux-"):
            raise ValueError("Deepgram /v2/speak requires a Flux TTS model")
        if self.sample_rate_hz != 24_000:
            raise ValueError("Interactive TTS V1 requires 24 kHz Deepgram output")
        if self.speed not in DEEPGRAM_FLUX_SPEEDS:
            raise ValueError("Deepgram speed is not supported by Flux TTS")
        if not -2 <= self.expressivity <= 2:
            raise ValueError("Deepgram expressivity must be between -2 and 2")


InteractiveTTSProviderSettings: TypeAlias = (
    QwenTTSRealtimeSettings | DeepgramFluxTTSSettings
)


@dataclass(frozen=True)
class ResolvedInteractiveTTSProfile:
    safe: SafeVoiceProfile
    provider_id: str
    secret_ref: str
    settings: InteractiveTTSProviderSettings


@dataclass(frozen=True)
class InteractiveTTSUtterance:
    internal_utterance_id: str
    trace_id: str
    locale: str | None


@dataclass
class CancellationSignal:
    event: asyncio.Event
    reason: str | None = None

    @classmethod
    def create(cls) -> "CancellationSignal":
        return cls(event=asyncio.Event())

    @property
    def is_cancelled(self) -> bool:
        return self.event.is_set()

    def cancel(self, reason: str | None = None) -> None:
        if not self.event.is_set():
            self.reason = reason
            self.event.set()


class InteractiveTTSProviderSession(Protocol):
    def stream_utterance(
        self,
        request: InteractiveTTSUtterance,
        text_chunks: AsyncIterator[str],
        cancellation: CancellationSignal,
    ) -> AsyncIterator[bytes]: ...

    async def close(self) -> None: ...


class InteractiveTTSAdapter(Protocol):
    provider_id: str

    async def open(
        self,
        settings: InteractiveTTSProviderSettings,
        metadata: ProviderSessionMetadata,
    ) -> InteractiveTTSProviderSession: ...


class InteractiveTTSProfileResolver(Protocol):
    def list_safe_profiles(self, user_id: str) -> list[SafeVoiceProfile]: ...

    def resolve(
        self,
        user_id: str,
        profile_id: str | None,
    ) -> ResolvedInteractiveTTSProfile: ...
