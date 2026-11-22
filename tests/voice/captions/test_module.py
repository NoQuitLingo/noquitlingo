import asyncio
import json
from dataclasses import dataclass

import pytest

from app.services.voice.realtime_caption.models import (
    CaptionEndOfUtterance,
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionTranscriptSnapshot,
    ResolvedCaptionProfile,
    VoxtralCaptionSettings,
)
from app.services.voice.realtime_caption.module import (
    RealtimeCaptionLimits,
    RealtimeCaptionModule,
)


class FakeConnection:
    def __init__(self) -> None:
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
    def __init__(self) -> None:
        self.incoming_audio: list[bytes] = []
        self.finish_calls = 0
        self.close_calls = 0
        self.events_queue: asyncio.Queue[object] = asyncio.Queue()

    async def send_audio(self, pcm16_16khz_mono):
        self.incoming_audio.append(pcm16_16khz_mono)

    async def finish_input(self):
        self.finish_calls += 1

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
        await self.events_queue.put(None)


@dataclass
class FakeAdapter:
    session: FakeProviderSession
    provider_id: str = "voxtral"

    async def open(self, settings, metadata):
        assert isinstance(settings, VoxtralCaptionSettings)
        assert metadata.user_id == "user-1"
        return self.session


class FakeResolver:
    def resolve(self, user_id, mode):
        assert user_id == "user-1"
        assert mode in {"dictation", "continuous"}
        return ResolvedCaptionProfile(
            id="realtime-caption-default",
            provider_id="voxtral",
            secret_ref="fake-secret",
            settings=VoxtralCaptionSettings(
                upstream_url="ws://caption.test/ws",
                api_key="",
                model="test-model",
                proxy=None,
            ),
            dictation_max_seconds=60,
            continuous_max_seconds=3600,
        )


def build_harness():
    connection = FakeConnection()
    provider = FakeProviderSession()
    module = RealtimeCaptionModule(
        adapters={"voxtral": FakeAdapter(provider)},
        profile_resolver=FakeResolver(),
        limits=RealtimeCaptionLimits(session_idle_timeout_seconds=2),
    )
    return connection, provider, module


async def start_session(connection, module, *, mode="dictation"):
    await connection.send_control(
        {
            "type": "session.start",
            "protocol_version": 1,
            "mode": mode,
            "language": "auto",
        }
    )
    task = asyncio.create_task(module.run(connection, user_id="user-1"))
    ready = await connection.wait_for_json("session.ready")
    assert ready["input_audio"] == {
        "encoding": "pcm_s16le",
        "sample_rate_hz": 16000,
        "channels": 1,
    }
    return task


@pytest.mark.asyncio
async def test_module_sends_binary_pcm_and_replaces_partial_hypotheses():
    connection, provider, module = build_harness()
    task = await start_session(connection, module)

    await connection.send_audio(b"\x01\x00\x02\x00")
    async with asyncio.timeout(1):
        while not provider.incoming_audio:
            await asyncio.sleep(0)
    assert provider.incoming_audio == [b"\x01\x00\x02\x00"]

    await provider.emit(CaptionTranscriptSnapshot("What does this mean"))
    await provider.emit(CaptionTranscriptSnapshot("What does this phrase mean"))
    second_partial = await connection.wait_for_json("transcript.partial", count=2)
    assert second_partial == {
        "type": "transcript.partial",
        "segment_id": 1,
        "revision": 2,
        "text": "What does this phrase mean",
    }
    partials = [
        payload["text"]
        for kind, payload in connection.output
        if kind == "json" and payload.get("type") == "transcript.partial"
    ]
    assert partials == ["What does this mean", "What does this phrase mean"]

    await connection.send_control({"type": "input.end"})
    await connection.wait_for_json("input.ended")
    assert provider.finish_calls == 1
    await provider.emit(CaptionTranscriptFinal("What does this phrase mean?"))
    await provider.emit(CaptionProviderTerminal())
    completed = await connection.wait_for_json("session.completed")
    assert completed == {
        "type": "session.completed",
        "text": "What does this phrase mean?",
        "reason": "client_stop",
    }
    await asyncio.wait_for(task, timeout=1)
    assert connection.closed is True
    assert provider.close_calls == 1


@pytest.mark.asyncio
async def test_dictation_endpointing_finishes_input_but_continuous_mode_does_not():
    connection, provider, module = build_harness()
    task = await start_session(connection, module)
    await provider.emit(CaptionEndOfUtterance())
    ended = await connection.wait_for_json("input.ended")
    assert ended["reason"] == "end_of_utterance"
    assert provider.finish_calls == 1
    await provider.emit(CaptionProviderTerminal())
    await connection.wait_for_json("session.completed")
    await asyncio.wait_for(task, timeout=1)

    connection, provider, module = build_harness()
    task = await start_session(connection, module, mode="continuous")
    await provider.emit(CaptionEndOfUtterance())
    await asyncio.sleep(0.02)
    assert provider.finish_calls == 0
    await connection.send_control({"type": "input.end"})
    await connection.wait_for_json("input.ended")
    assert provider.finish_calls == 1
    await provider.emit(CaptionProviderTerminal())
    await connection.wait_for_json("session.completed")
    await asyncio.wait_for(task, timeout=1)
