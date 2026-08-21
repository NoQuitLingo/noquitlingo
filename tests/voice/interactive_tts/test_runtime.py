import asyncio

import pytest

from app.services.voice.shared.errors import VoiceError
from app.services.voice.shared.runtime import (
    BoundedAsyncQueue,
    GenerationGate,
    QueueClosed,
    QueueLimitExceeded,
    SerializedWebSocketWriter,
)


@pytest.mark.asyncio
async def test_bounded_async_queue_limits_items_and_bytes_and_drains_on_close():
    queue = BoundedAsyncQueue[str](
        max_items=2,
        max_weight=5,
        weigh=lambda value: len(value.encode()),
    )
    await queue.put("ab")
    await queue.put("cd")

    with pytest.raises(QueueLimitExceeded):
        await queue.put("e")

    await queue.close()
    assert await queue.get() == "ab"
    assert await queue.get() == "cd"
    with pytest.raises(QueueClosed):
        await queue.get()


class ControlledConnection:
    def __init__(self):
        self.frames = []
        self.audio_started = asyncio.Event()
        self.release_audio = asyncio.Event()

    async def send_json(self, payload):
        self.frames.append(("json", payload))

    async def send_bytes(self, payload):
        self.audio_started.set()
        await self.release_audio.wait()
        self.frames.append(("binary", payload))


@pytest.mark.asyncio
async def test_serialized_writer_places_terminal_after_inflight_audio_and_closes_gate():
    connection = ControlledConnection()
    writer = SerializedWebSocketWriter(
        connection,
        send_timeout_seconds=1,
        max_binary_frame_bytes=32,
    )
    gate = GenerationGate()
    generation = gate.open()

    audio_task = asyncio.create_task(
        writer.send_audio(b"\x00\x00", gate=gate, generation=generation)
    )
    await connection.audio_started.wait()
    terminal_task = asyncio.create_task(
        writer.finish_generation(
            gate=gate,
            generation=generation,
            messages=[{"type": "utterance.done"}],
        )
    )
    await asyncio.sleep(0)
    assert not terminal_task.done()

    connection.release_audio.set()
    assert await audio_task is True
    await terminal_task

    assert connection.frames == [
        ("binary", b"\x00\x00"),
        ("json", {"type": "utterance.done"}),
    ]
    assert (
        await writer.send_audio(b"\x01\x00", gate=gate, generation=generation) is False
    )


class SlowConnection:
    async def send_json(self, payload):
        await asyncio.Event().wait()

    async def send_bytes(self, payload):
        await asyncio.Event().wait()


@pytest.mark.asyncio
async def test_serialized_writer_maps_slow_client_to_stable_error():
    writer = SerializedWebSocketWriter(
        SlowConnection(),
        send_timeout_seconds=0.01,
        max_binary_frame_bytes=32,
    )

    with pytest.raises(VoiceError) as exc_info:
        await writer.send_json({"type": "session.ready"})

    assert exc_info.value.code == "client_too_slow"
