"""Typed seam for live speech recognition providers."""

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Literal, Protocol, TypeAlias

from app.services.asr import AsrRoute
from app.services.voice.shared.profiles import ProviderSessionMetadata

CaptionMode = Literal["dictation", "continuous"]


@dataclass(frozen=True)
class VoxtralCaptionSettings:
    upstream_url: str
    api_key: str = field(repr=False)
    model: str
    proxy: None = None

    @property
    def destination(self) -> tuple[str, str]:
        return self.upstream_url, self.model


@dataclass(frozen=True)
class FunAsrCaptionSettings:
    api_key: str = field(repr=False)
    model: str
    audio_format: Literal["pcm"]
    sample_rate_hz: Literal[16000]
    proxy: str | bool | None = field(repr=False)
    upstream_url: str = ""

    @property
    def destination(self) -> tuple[str, str]:
        return self.upstream_url, self.model


@dataclass(frozen=True)
class XfyunCaptionSettings:
    upstream_url: str
    app_id: str = field(repr=False)
    access_key_id: str = field(repr=False)
    access_key_secret: str = field(repr=False)
    language: str
    proxy: str | bool | None = field(repr=False)
    model: str

    @property
    def destination(self) -> tuple[str, str]:
        return self.upstream_url, self.model


CaptionProviderSettings: TypeAlias = (
    VoxtralCaptionSettings | FunAsrCaptionSettings | XfyunCaptionSettings
)


@dataclass(frozen=True)
class ResolvedCaptionProfile:
    id: str
    provider_id: str
    secret_ref: str
    settings: CaptionProviderSettings
    dictation_max_seconds: int
    continuous_max_seconds: int
    route: AsrRoute | None = None

    def max_seconds_for(self, mode: CaptionMode) -> int:
        return (
            self.dictation_max_seconds
            if mode == "dictation"
            else self.continuous_max_seconds
        )


class CaptionProfileResolver(Protocol):
    def resolve(self, user_id: str, mode: CaptionMode) -> ResolvedCaptionProfile: ...


@dataclass(frozen=True)
class CaptionTranscriptSnapshot:
    """Complete replaceable text for the current unstable segment."""

    text: str


@dataclass(frozen=True)
class CaptionWord:
    """Provider timing in seconds relative to this session's input audio."""

    text: str
    start_time: float
    end_time: float


@dataclass(frozen=True)
class CaptionTranscriptFinal:
    """Stable text; optional internal word timing is not part of Caption V1."""

    text: str
    words: tuple[CaptionWord, ...] = ()


@dataclass(frozen=True)
class CaptionEndOfUtterance:
    """A provider-confirmed speech boundary, not a provider terminal."""


@dataclass(frozen=True)
class CaptionProviderTerminal:
    """The provider accepted finalization and emitted all transcript events."""


CaptionProviderEvent: TypeAlias = (
    CaptionTranscriptSnapshot
    | CaptionTranscriptFinal
    | CaptionEndOfUtterance
    | CaptionProviderTerminal
)


class RealtimeCaptionProviderSession(Protocol):
    async def send_audio(self, pcm16_16khz_mono: bytes) -> None: ...

    async def finish_input(self) -> None: ...

    def events(self) -> AsyncIterator[CaptionProviderEvent]: ...

    async def close(self) -> None: ...


class RealtimeCaptionAdapter(Protocol):
    provider_id: str

    async def open(
        self,
        settings: CaptionProviderSettings,
        metadata: ProviderSessionMetadata,
    ) -> RealtimeCaptionProviderSession: ...
