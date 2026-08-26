"""Bounded ordered text delivery for one interactive utterance."""

from collections.abc import AsyncIterator

from app.services.voice.shared.runtime import (
    BoundedAsyncQueue,
    QueueClosed,
    QueueLimitExceeded,
)


class InteractiveTextQueue:
    def __init__(self, *, max_items: int, max_bytes: int) -> None:
        self._queue = BoundedAsyncQueue[str](
            max_items=max_items,
            max_weight=max_bytes,
            weigh=lambda text: len(text.encode("utf-8")),
        )
        self._iterator_claimed = False
        self._aborted = False

    @property
    def queued_bytes(self) -> int:
        return self._queue.weight

    @property
    def queued_items(self) -> int:
        return self._queue.item_count

    @property
    def closed(self) -> bool:
        return self._queue.closed

    @property
    def aborted(self) -> bool:
        return self._aborted

    async def append(self, text: str) -> None:
        await self._queue.put(text)

    async def end(self) -> None:
        await self._queue.close()

    async def abort(self) -> None:
        self._aborted = True
        await self._queue.close(discard=True)

    def chunks(self) -> AsyncIterator[str]:
        if self._iterator_claimed:
            raise RuntimeError("Interactive text queue supports one consumer")
        self._iterator_claimed = True
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[str]:
        while True:
            try:
                yield await self._queue.get()
            except QueueClosed:
                return


__all__ = ["InteractiveTextQueue", "QueueClosed", "QueueLimitExceeded"]
