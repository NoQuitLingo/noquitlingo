"""Typed seam for stateful, full-duplex realtime conversations."""

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Literal, Protocol, TypeAlias

from app.services.voice.shared.profiles import ProviderSessionMetadata

ConversationRole = Literal["user", "assistant"]
ConversationResponseStatus = Literal[
    "completed",
    "cancelled",
    "interrupted",
    "failed",
]


@dataclass(frozen=True)
class GeminiConversationSettings:
    model: str
    voice_name: str
    system_instruction: str
    max_output_tokens: int | None = None

    def __post_init__(self) -> None:
        if not self.model.strip():
            raise ValueError("Gemini conversation model must be configured")
        if not self.voice_name.strip():
            raise ValueError("Gemini conversation voice must be configured")
        if not self.system_instruction.strip():
            raise ValueError("Conversation system instruction cannot be blank")


ConversationProviderSettings: TypeAlias = GeminiConversationSettings


@dataclass(frozen=True)
class ResolvedConversationProfile:
    id: str
    provider_id: str
    secret_ref: str
    settings: ConversationProviderSettings


class ConversationProfileResolver(Protocol):
    def resolve(
        self,
        user_id: str,
        profile_id: str | None,
        system_instruction: str | None,
    ) -> ResolvedConversationProfile: ...


@dataclass(frozen=True)
class ConversationAudioChunk:
    pcm16_24khz_mono: bytes


@dataclass(frozen=True)
class ConversationTranscriptDelta:
    role: ConversationRole
    text: str
    utterance_id: str | None = None


@dataclass(frozen=True)
class ConversationResponseTerminal:
    status: ConversationResponseStatus


@dataclass(frozen=True)
class ConversationUsage:
    quantities: dict[str, int]


ConversationProviderEvent: TypeAlias = (
    ConversationAudioChunk
    | ConversationTranscriptDelta
    | ConversationResponseTerminal
    | ConversationUsage
)


class RealtimeConversationProviderSession(Protocol):
    async def send_audio(self, pcm16_16khz_mono: bytes) -> None: ...

    async def finish_input(self) -> None: ...

    async def interrupt(self, *, played_output_ms: int | None = None) -> None: ...

    def events(self) -> AsyncIterator[ConversationProviderEvent]: ...

    async def close(self) -> None: ...


class RealtimeConversationAdapter(Protocol):
    provider_id: str

    async def open(
        self,
        settings: ConversationProviderSettings,
        metadata: ProviderSessionMetadata,
    ) -> RealtimeConversationProviderSession: ...
