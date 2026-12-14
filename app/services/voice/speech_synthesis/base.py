"""Stable speech-synthesis contracts shared by providers and callers."""

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Awaitable, Callable, Literal, Protocol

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
    # A preset-only provider can support a locale without the selected voice
    # supporting it. Resolve the actual preset before metering or dispatch.
    voice_language: Callable[[VoiceSelection], str] | None = None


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


@dataclass
class SynthesisStream:
    info: SynthesisAudioInfo
    chunks: AsyncIterator[bytes]
    close_callback: Callable[[], Awaitable[None]] | None = field(
        default=None, repr=False
    )
    _close_lock: asyncio.Lock = field(
        default_factory=asyncio.Lock, init=False, repr=False
    )
    _close_task: asyncio.Task[None] | None = field(default=None, init=False, repr=False)

    async def aclose(self) -> None:
        """Idempotently release iterator and provider-owned resources."""

        async with self._close_lock:
            if self._close_task is None:
                self._close_task = asyncio.create_task(self._close_resources())
            close_task = self._close_task

        # Disconnect cancellation must not detach provider cleanup. A later
        # close call joins the same task instead of mistaking partial cleanup
        # for a completed close.
        await asyncio.shield(close_task)

    async def _close_resources(self) -> None:
        try:
            close = getattr(self.chunks, "aclose", None)
            if close is not None:
                await close()
        finally:
            if self.close_callback is not None:
                await self.close_callback()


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
