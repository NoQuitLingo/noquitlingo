"""Adapter for the Voxtral-compatible realtime worker protocol."""

import asyncio
import base64
import json
from contextlib import suppress
from typing import Any

from app.services.voice.shared.errors import (
    ProviderProtocolError,
    ProviderUnavailableError,
)
from app.services.voice.shared.profiles import ProviderSessionMetadata

from ..models import (
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionTranscriptSnapshot,
    VoxtralCaptionSettings,
)
from ._connection import FixedEndpointConnect
from ._events import CaptionEventStream


class VoxtralRealtimeCaptionAdapter:
    provider_id = "voxtral"

    def __init__(self, *, connect=FixedEndpointConnect) -> None:
        self._connect = connect

    async def open(
        self,
        settings: VoxtralCaptionSettings,
        metadata: ProviderSessionMetadata,
    ) -> "VoxtralRealtimeCaptionSession":
        if not isinstance(settings, VoxtralCaptionSettings):
            raise ProviderProtocolError("Voxtral caption settings were invalid")
        headers = (
            {"Authorization": f"Bearer {settings.api_key}"}
            if settings.api_key
            else None
        )
        try:
            upstream = await self._connect(
                settings.upstream_url,
                additional_headers=headers,
                max_size=None,
                proxy=settings.proxy,
            )
        except Exception as exc:
            raise ProviderUnavailableError(
                "Voxtral realtime caption connection failed"
            ) from exc
        session = VoxtralRealtimeCaptionSession(
            upstream=upstream,
            model=settings.model,
        )
        try:
            if metadata.before_buffered_audio_send is not None:
                await metadata.before_buffered_audio_send()
            await session.start()
        except BaseException:
            await session.close()
            raise
        return session


class VoxtralRealtimeCaptionSession:
    def __init__(self, *, upstream: Any, model: str) -> None:
        self._upstream = upstream
        self._model = model
        self._events = CaptionEventStream()
        self._reader_task: asyncio.Task[None] | None = None
        self._finished = False
        self._closed = False
        self._partial = ""

    async def start(self) -> None:
        await self._upstream.send(
            json.dumps({"type": "session.update", "model": self._model})
        )
        await self._upstream.send(
            json.dumps({"type": "input_audio_buffer.commit", "final": False})
        )
        self._reader_task = asyncio.create_task(
            self._read_upstream(),
            name="voxtral-caption-reader",
        )

    async def send_audio(self, pcm16_16khz_mono: bytes) -> None:
        if self._finished:
            return
        await self._upstream.send(
            json.dumps(
                {
                    "type": "input_audio_buffer.append",
                    "audio": base64.b64encode(pcm16_16khz_mono).decode("ascii"),
                }
            )
        )

    async def finish_input(self) -> None:
        if self._finished:
            return
        self._finished = True
        await self._upstream.send(
            json.dumps({"type": "input_audio_buffer.commit", "final": True})
        )

    def events(self):
        return self._events.events()

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        reader = self._reader_task
        self._reader_task = None
        if reader is not None:
            reader.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await reader
        with suppress(Exception):
            await self._upstream.close()
        await self._events.end()

    async def _read_upstream(self) -> None:
        try:
            async for raw in self._upstream:
                if isinstance(raw, bytes):
                    continue
                try:
                    payload = json.loads(str(raw))
                except json.JSONDecodeError:
                    raise ProviderProtocolError("Voxtral returned a non-JSON event")
                if not isinstance(payload, dict):
                    raise ProviderProtocolError(
                        "Voxtral returned an invalid event object"
                    )
                event_type = payload.get("type")
                if event_type == "transcription.delta":
                    delta = payload.get("delta")
                    if not isinstance(delta, str):
                        raise ProviderProtocolError(
                            "Voxtral transcript delta was invalid"
                        )
                    self._partial += delta
                    await self._events.emit(CaptionTranscriptSnapshot(self._partial))
                    continue
                if event_type == "transcription.done":
                    text = payload.get("text")
                    final_text = text if isinstance(text, str) else self._partial
                    if final_text:
                        await self._events.emit(CaptionTranscriptFinal(final_text))
                    await self._events.emit(CaptionProviderTerminal())
                    await self._events.end()
                    return
                if event_type == "error":
                    raise ProviderProtocolError("Voxtral realtime task failed")
            raise ProviderProtocolError(
                "Voxtral event stream ended without transcription.done"
            )
        except asyncio.CancelledError:
            raise
        except ProviderProtocolError as exc:
            await self._events.fail(exc)
        except Exception as exc:
            await self._events.fail(
                ProviderUnavailableError("Voxtral realtime caption stream failed")
            )
            _ = exc
