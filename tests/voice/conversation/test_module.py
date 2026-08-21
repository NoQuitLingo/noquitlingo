import asyncio
import json
from dataclasses import dataclass

import pytest

from app.services.voice.realtime_conversation.models import (
    ConversationAudioChunk,
    ConversationResponseTerminal,
    ConversationTranscriptDelta,
    GeminiConversationSettings,
    ResolvedConversationProfile,
)
from app.services.voice.realtime_conversation.module import (
    RealtimeConversationLimits,
    RealtimeConversationModule,
)


class FakeConnection:
    def __init__(self):
        self.incoming: asyncio.Queue[dict[str, object]] = asyncio.Queue()
        self.output: list[tuple[str, object]] = []
        self.output_changed = asyncio.Event()
        self.closed = False

    async def receive(self):
        return await self.incoming.get()

    async def send_json(self, payload):
        self.output.append(("json", payload))
        self.output_changed.set()

    async def send_bytes(self, payload):
        self.output.append(("bytes", payload))
        self.output_changed.set()

    async def close(self, code=1000, reason=""):
        self.closed = True
        self.output.append(("close", (code, reason)))
        self.output_changed.set()

    async def send_control(self, payload):
        await self.incoming.put(
            {"type": "websocket.receive", "text": json.dumps(payload)}
        )

    async def send_audio(self, payload):
        await self.incoming.put({"type": "websocket.receive", "bytes": payload})

    async def wait_for_json(self, message_type, *, count=1):
        async with asyncio.timeout(1):
            while True:
                matches = [
                    payload
                    for kind, payload in self.output
                    if kind == "json" and payload.get("type") == message_type
                ]
                if len(matches) >= count:
                    return matches[-1]
                self.output_changed.clear()
                await self.output_changed.wait()


class FakeProviderSession:
    def __init__(self):
        self.incoming_audio = []
        self.finish_calls = 0
        self.interrupt_calls = []
        self.close_calls = 0
        self.events_queue = asyncio.Queue()
        self.closed = False

    async def send_audio(self, pcm16_16khz_mono):
        self.incoming_audio.append(pcm16_16khz_mono)

    async def finish_input(self):
        self.finish_calls += 1

    async def interrupt(self, *, played_output_ms=None):
        self.interrupt_calls.append(played_output_ms)

    async def events(self):
        while True:
            event = await self.events_queue.get()
            if event is None:
                return
            yield event

    async def emit(self, event):
        await self.events_queue.put(event)

    async def close(self):
        self.close_calls += 1
        if self.closed:
            return
        self.closed = True
        await self.events_queue.put(None)


@dataclass
class FakeAdapter:
    session: FakeProviderSession
    provider_id: str = "gemini"

    async def open(self, settings, metadata):
        assert isinstance(settings, GeminiConversationSettings)
        assert metadata.user_id == "user-1"
        return self.session


class FakeResolver:
    def resolve(self, user_id, profile_id, system_instruction):
        assert user_id == "user-1"
        assert profile_id in {None, "conversation-default"}
        return ResolvedConversationProfile(
            id="conversation-default",
            provider_id="gemini",
            secret_ref="fake-secret",
            settings=GeminiConversationSettings(
                model="gemini-test",
                voice_name="Puck",
                system_instruction=system_instruction or "Be helpful.",
            ),
        )


def build_harness():
    connection = FakeConnection()
    provider = FakeProviderSession()
    module = RealtimeConversationModule(
        adapters={"gemini": FakeAdapter(provider)},
        profile_resolver=FakeResolver(),
        limits=RealtimeConversationLimits(
            provider_reset_timeout_seconds=0.25,
            session_idle_timeout_seconds=2,
        ),
    )
    return connection, provider, module


async def start_session(connection, module):
    await connection.send_control(
        {
            "type": "session.start",
            "protocol_version": 1,
            "system_instruction": "Be a test tutor.",
        }
    )
    task = asyncio.create_task(module.run(connection, user_id="user-1"))
    ready = await connection.wait_for_json("session.ready")
    assert ready["input_audio"] == {
        "encoding": "pcm_s16le",
        "sample_rate_hz": 16000,
        "channels": 1,
    }
    assert ready["output_audio"] == {
        "encoding": "pcm_s16le",
        "sample_rate_hz": 24000,
        "channels": 1,
    }
    input_ready = await connection.wait_for_json("input.ready")
    return task, input_ready["turn_id"]


@pytest.mark.asyncio
async def test_conversation_normalizes_events_with_ids_and_binary_pcm():
    connection, provider, module = build_harness()
    task, turn_id = await start_session(connection, module)

    await connection.send_audio(b"\x01\x00\x02\x00")
    async with asyncio.timeout(1):
        while not provider.incoming_audio:
            await asyncio.sleep(0)
    assert provider.incoming_audio == [b"\x01\x00\x02\x00"]

    await connection.send_control({"type": "input.end", "turn_id": turn_id})
    async with asyncio.timeout(1):
        while provider.finish_calls == 0:
            await asyncio.sleep(0)

    await provider.emit(ConversationTranscriptDelta(role="user", text="Hello"))
    await provider.emit(ConversationTranscriptDelta(role="assistant", text="Hi there"))
    await provider.emit(ConversationAudioChunk(b"\x03\x00\x04\x00"))
    await provider.emit(ConversationResponseTerminal(status="completed"))
    done = await connection.wait_for_json("response.done")

    assert done["turn_id"] == turn_id
    assert done["status"] == "completed"
    assert done["response_id"].startswith("conv_r_")
    assert ("bytes", b"\x03\x00\x04\x00") in connection.output
    transcript_done = [
        payload
        for kind, payload in connection.output
        if kind == "json" and payload.get("type") == "transcript.done"
    ]
    assert {item["role"] for item in transcript_done} == {"user", "assistant"}
    assert {item["status"] for item in transcript_done} == {"final"}

    response_started_index = next(
        index
        for index, item in enumerate(connection.output)
        if item[0] == "json" and item[1].get("type") == "response.started"
    )
    audio_index = connection.output.index(("bytes", b"\x03\x00\x04\x00"))
    done_index = connection.output.index(("json", done))
    assert response_started_index < audio_index < done_index

    await connection.send_control({"type": "session.close"})
    await connection.wait_for_json("session.closed")
    await asyncio.wait_for(task, timeout=1)
    assert provider.close_calls >= 1


@pytest.mark.asyncio
async def test_interrupt_suppresses_late_output_until_provider_reset():
    connection, provider, module = build_harness()
    task, _turn_id = await start_session(connection, module)

    await provider.emit(ConversationAudioChunk(b"\x01\x00"))
    started = await connection.wait_for_json("response.started")
    await connection.send_control(
        {
            "type": "response.interrupt",
            "response_id": started["response_id"],
            "played_output_ms": 80,
        }
    )
    done = await connection.wait_for_json("response.done")
    assert done["status"] == "interrupted"
    assert provider.interrupt_calls == [80]

    # The explicit product interrupt enters a bounded provider-reset window;
    # microphone bytes cannot be attached to the stale turn during that window.
    await connection.send_audio(b"\x02\x00")
    await asyncio.sleep(0.02)
    assert provider.incoming_audio == []

    bytes_before_late_audio = sum(
        1 for kind, _payload in connection.output if kind == "bytes"
    )
    await provider.emit(ConversationAudioChunk(b"\x09\x00"))
    await asyncio.sleep(0.02)
    assert (
        sum(1 for kind, _payload in connection.output if kind == "bytes")
        == bytes_before_late_audio
    )

    await provider.emit(ConversationResponseTerminal(status="interrupted"))
    await connection.wait_for_json("input.ready", count=2)
    await connection.send_audio(b"\x03\x00")
    async with asyncio.timeout(1):
        while not provider.incoming_audio:
            await asyncio.sleep(0)
    assert provider.incoming_audio == [b"\x03\x00"]
    assert (
        len(
            [
                payload
                for kind, payload in connection.output
                if kind == "json"
                and payload.get("type") == "response.done"
                and payload.get("response_id") == started["response_id"]
            ]
        )
        == 1
    )

    await connection.send_control({"type": "session.close"})
    await connection.wait_for_json("session.closed")
    await asyncio.wait_for(task, timeout=1)
