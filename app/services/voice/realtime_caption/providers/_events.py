"""Small event-stream helper shared by caption adapters."""

import asyncio
from collections.abc import AsyncIterator

from app.services.voice.shared.errors import ProviderProtocolError, VoiceError

from ..models import CaptionProviderEvent

_END = object()


class CaptionEventStream:
    def __init__(self) -> None:
        self._queue: asyncio.Queue[CaptionProviderEvent | VoiceError | object] = (
            asyncio.Queue()
        )
        self._ended = False

    async def emit(self, event: CaptionProviderEvent) -> None:
        if not self._ended:
            await self._queue.put(event)

    async def fail(self, error: VoiceError) -> None:
        if self._ended:
            return
        self._ended = True
        await self._queue.put(error)
        await self._queue.put(_END)

    async def end(self) -> None:
        if self._ended:
            return
        self._ended = True
        await self._queue.put(_END)

    async def events(self) -> AsyncIterator[CaptionProviderEvent]:
        while True:
            item = await self._queue.get()
            if item is _END:
                return
            if isinstance(item, VoiceError):
                raise item
            if not isinstance(item, CaptionProviderEvent.__args__):
                raise ProviderProtocolError("Caption adapter queued an invalid event")
            yield item
