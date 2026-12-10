"""Live provider seam. Provider IDs are never execution authority."""

from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass
from typing import Any, Protocol

from app.models import assistant as m
from app.services.voice.realtime_conversation.models import ConversationProviderEvent
from .catalog import Tool


@dataclass(frozen=True)
class Requested:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class Cancelled:
    ids: tuple[str, ...]


@dataclass(frozen=True)
class SpeechDone:
    pass


@dataclass(frozen=True)
class UserSpeech:
    active: bool
    audio_offset_ms: int | None


Event = ConversationProviderEvent | Requested | Cancelled | SpeechDone | UserSpeech


class LiveSession(Protocol):
    checkpoint: str | None
    async def send_text(self, text: str) -> None: ...
    async def send_audio(self, data: bytes) -> None: ...
    async def send_image(self, jpeg: bytes) -> None: ...
    async def finish_input(self) -> None: ...
    async def append_context(self, snapshot: m.Snapshot) -> None: ...
    async def replace_tools(self, revision: int, tools: Mapping[str, Tool]) -> None: ...
    async def submit(self, request: Requested, result: m.Success | m.Failure) -> None: ...
    def events(self) -> AsyncIterator[Event]: ...
    async def close(self) -> None: ...
