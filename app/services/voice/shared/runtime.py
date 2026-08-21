"""Concrete bounded-runtime helpers for realtime voice modules."""

import asyncio
from collections import deque
from collections.abc import Callable, Iterable
from typing import Generic, Protocol, TypeVar

from .errors import VoiceError

T = TypeVar("T")


class QueueLimitExceeded(RuntimeError):
    pass


class QueueClosed(RuntimeError):
    pass


class BoundedAsyncQueue(Generic[T]):
    """A FIFO bounded by both item count and caller-defined byte weight."""

    def __init__(
        self,
        *,
        max_items: int,
        max_weight: int,
        weigh: Callable[[T], int],
    ) -> None:
        if max_items <= 0 or max_weight <= 0:
            raise ValueError("Queue limits must be positive")
        self._max_items = max_items
        self._max_weight = max_weight
        self._weigh = weigh
        self._items: deque[tuple[T, int]] = deque()
        self._weight = 0
        self._closed = False
        self._condition = asyncio.Condition()

    @property
    def item_count(self) -> int:
        return len(self._items)

    @property
    def weight(self) -> int:
        return self._weight

    @property
    def closed(self) -> bool:
        return self._closed

    async def put(self, item: T) -> None:
        weight = self._weigh(item)
        if weight < 0:
            raise ValueError("Queue item weight cannot be negative")
        if weight > self._max_weight:
            raise QueueLimitExceeded("Queue item exceeds the total weight limit")

        async with self._condition:
            if self._closed:
                raise QueueClosed("Queue is closed")
            if len(self._items) >= self._max_items:
                raise QueueLimitExceeded("Queue item limit exceeded")
            if self._weight + weight > self._max_weight:
                raise QueueLimitExceeded("Queue weight limit exceeded")
            self._items.append((item, weight))
            self._weight += weight
            self._condition.notify(1)

    async def get(self) -> T:
        async with self._condition:
            while not self._items:
                if self._closed:
                    raise QueueClosed("Queue is closed")
                await self._condition.wait()
            item, weight = self._items.popleft()
            self._weight -= weight
            return item

    async def close(self, *, discard: bool = False) -> None:
        async with self._condition:
            self._closed = True
            if discard:
                self._items.clear()
                self._weight = 0
            self._condition.notify_all()


class GenerationGate:
    """Reject output from stale provider tasks without exposing provider IDs."""

    def __init__(self) -> None:
        self._next_generation = 0
        self._current: int | None = None

    def open(self) -> int:
        self._next_generation += 1
        self._current = self._next_generation
        return self._next_generation

    def is_current(self, generation: int) -> bool:
        return self._current == generation

    def invalidate(self, generation: int) -> None:
        if self._current == generation:
            self._current = None


class WebSocketWriterConnection(Protocol):
    async def send_json(self, payload: dict[str, object]) -> None: ...

    async def send_bytes(self, payload: bytes) -> None: ...


class SerializedWebSocketWriter:
    """Own every server frame and apply backpressure at a one-frame boundary."""

    def __init__(
        self,
        connection: WebSocketWriterConnection,
        *,
        send_timeout_seconds: float,
        max_binary_frame_bytes: int,
    ) -> None:
        if send_timeout_seconds <= 0 or max_binary_frame_bytes <= 0:
            raise ValueError("Writer limits must be positive")
        self._connection = connection
        self._send_timeout_seconds = send_timeout_seconds
        self._max_binary_frame_bytes = max_binary_frame_bytes
        self._lock = asyncio.Lock()
        self._closed = False

    async def send_json(self, payload: dict[str, object]) -> None:
        async with self._lock:
            self._ensure_open()
            await self._send_with_timeout(self._connection.send_json(payload))

    async def send_audio(
        self,
        payload: bytes,
        *,
        gate: GenerationGate,
        generation: int,
    ) -> bool:
        if not payload:
            return False
        if len(payload) > self._max_binary_frame_bytes:
            raise ValueError("Binary voice frame exceeds writer limit")

        async with self._lock:
            self._ensure_open()
            if not gate.is_current(generation):
                return False
            await self._send_with_timeout(self._connection.send_bytes(payload))
            return True

    async def invalidate_generation(
        self,
        gate: GenerationGate,
        generation: int,
    ) -> None:
        """Wait behind any in-flight frame, then make later frames stale."""

        async with self._lock:
            gate.invalidate(generation)

    async def finish_generation(
        self,
        *,
        gate: GenerationGate,
        generation: int,
        messages: Iterable[dict[str, object]],
    ) -> None:
        """Atomically invalidate audio before emitting terminal JSON messages."""

        async with self._lock:
            self._ensure_open()
            gate.invalidate(generation)
            for message in messages:
                await self._send_with_timeout(self._connection.send_json(message))

    async def close(self) -> None:
        async with self._lock:
            self._closed = True

    def _ensure_open(self) -> None:
        if self._closed:
            raise QueueClosed("WebSocket writer is closed")

    async def _send_with_timeout(self, awaitable) -> None:
        try:
            async with asyncio.timeout(self._send_timeout_seconds):
                await awaitable
        except TimeoutError as exc:
            raise VoiceError(
                "client_too_slow",
                scope="session",
                retryable=True,
            ) from exc
