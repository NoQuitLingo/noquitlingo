"""Live provider seam. Provider IDs are never execution authority."""

from collections.abc import AsyncIterator, Callable, Mapping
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
    # A delegated task can span backend responses and overlap other speech.
    group_id: str | None = None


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
    utterance_id: str | None = None


@dataclass(frozen=True)
class PlaybackItem:
    id: str


@dataclass(frozen=True)
class Recovering:
    pass


@dataclass(frozen=True)
class Recovered:
    pass


Event = (
    ConversationProviderEvent
    | Requested
    | Cancelled
    | SpeechDone
    | UserSpeech
    | PlaybackItem
    | Recovering
    | Recovered
)


class LiveSession(Protocol):
    """Audio and work are independent; not every session produces turn terminals."""

    async def send_text(self, text: str) -> None: ...
    async def send_audio(self, data: bytes) -> None: ...
    async def finish_input(self) -> None: ...
    async def append_context(self, snapshot: m.Snapshot) -> None: ...
    async def replace_tools(self, revision: int, tools: Mapping[str, Tool]) -> None: ...
    async def submit(
        self, request: Requested, result: m.Success | m.Failure
    ) -> None: ...
    def events(self) -> AsyncIterator[Event]: ...
    # Some providers only finalize cumulative usage during graceful close.
    async def close(self) -> Mapping[str, int] | None: ...


class CameraSession(LiveSession, Protocol):
    async def send_image(self, jpeg: bytes) -> None: ...


class PlaybackSession(LiveSession, Protocol):
    """Client-clocked output and bounded upstream replacement, not Gemini checkpoints."""

    can_recover: Callable[[], bool] | None

    async def set_speakerphone(self, enabled: bool) -> None: ...
    async def report_playback(
        self, playback_id: str, played_ms: int, interrupted: bool
    ) -> None: ...
    async def interrupt(self) -> None: ...
    async def discard_input(self) -> None: ...
