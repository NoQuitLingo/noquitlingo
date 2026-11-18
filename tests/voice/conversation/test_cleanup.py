import asyncio
import json

import pytest

from app.services.voice.realtime_conversation.models import (
    ConversationAudioChunk,
    GeminiConversationSettings,
    ResolvedConversationProfile,
)
from app.services.voice.realtime_conversation.module import (
    RealtimeConversationLimits,
    RealtimeConversationModule,
)


class Connection:
    def __init__(self):
        self.incoming = asyncio.Queue()
        self.json = []
        self.changed = asyncio.Event()
        self.closed = False

    async def receive(self):
        return await self.incoming.get()

    async def send_json(self, payload):
        self.json.append(payload)
        self.changed.set()

    async def send_bytes(self, _payload):
        pass

    async def close(self, code=1000, reason=""):
        self.closed = True

    async def control(self, payload):
        await self.incoming.put(
            {"type": "websocket.receive", "text": json.dumps(payload)}
        )

    async def wait_for(self, kind):
        async with asyncio.timeout(1):
            while True:
                match = next(
                    (item for item in reversed(self.json) if item["type"] == kind),
                    None,
                )
                if match:
                    return match
                self.changed.clear()
                await self.changed.wait()


class StubbornProvider:
    def __init__(self):
        self.events_queue = asyncio.Queue()
        self.release = asyncio.Event()
        self.close_calls = 0

    async def send_audio(self, _audio):
        pass

    async def finish_input(self):
        pass

    async def interrupt(self, *, played_output_ms=None):
        pass

    async def events(self):
        while not self.release.is_set():
            try:
                event = await self.events_queue.get()
            except asyncio.CancelledError:
                continue
            yield event

    async def close(self):
        self.close_calls += 1
        # Deliberately leave events() blocked to exercise bounded cleanup.


class Adapter:
    provider_id = "gemini"

    def __init__(self, provider):
        self.provider = provider

    async def open(self, _settings, _metadata):
        return self.provider


class Resolver:
    def resolve(self, _user_id, _profile_id, _instruction):
        return ResolvedConversationProfile(
            id="default",
            provider_id="gemini",
            secret_ref="fake",
            settings=GeminiConversationSettings("model", "voice", "instruction"),
        )


@pytest.mark.asyncio
async def test_client_close_finishes_settlement_after_provider_events_end():
    class DrainingProvider(StubbornProvider):
        def __init__(self):
            super().__init__()
            self.events_ended = asyncio.Event()
            self.settled = False

        async def events(self):
            while True:
                event = await self.events_queue.get()
                if event is None:
                    self.events_ended.set()
                    return
                yield event

        async def close(self):
            self.close_calls += 1
            await self.events_queue.put(None)
            await self.release.wait()
            self.settled = True

    connection = Connection()
    provider = DrainingProvider()
    module = RealtimeConversationModule(
        adapters={"gemini": Adapter(provider)}, profile_resolver=Resolver()
    )
    await connection.control({"type": "session.start", "protocol_version": 1})
    task = asyncio.create_task(module.run(connection, user_id="user"))
    await connection.wait_for("session.ready")
    await connection.control({"type": "session.close"})
    await asyncio.wait_for(provider.events_ended.wait(), timeout=1)
    done, _ = await asyncio.wait({task}, timeout=0.02)
    provider.release.set()
    await asyncio.wait_for(task, timeout=1)

    assert not done, "Provider stream termination cancelled the close settlement"
    assert provider.settled
    assert connection.closed
    assert [event["type"] for event in connection.json].count("session.closed") == 1


@pytest.mark.asyncio
async def test_interrupt_reset_timeout_does_not_wait_forever_for_stubborn_provider():
    connection = Connection()
    provider = StubbornProvider()
    module = RealtimeConversationModule(
        adapters={"gemini": Adapter(provider)},
        profile_resolver=Resolver(),
        limits=RealtimeConversationLimits(
            provider_reset_timeout_seconds=0.01,
            provider_close_timeout_seconds=0.01,
            force_cancel_wait_seconds=0.01,
            session_idle_timeout_seconds=2,
        ),
    )
    await connection.control({"type": "session.start", "protocol_version": 1})
    task = asyncio.create_task(module.run(connection, user_id="user"))
    await connection.wait_for("session.ready")
    await provider.events_queue.put(ConversationAudioChunk(b"\x01\x00"))
    started = await connection.wait_for("response.started")
    await connection.control(
        {
            "type": "response.interrupt",
            "response_id": started["response_id"],
        }
    )
    await connection.wait_for("response.done")

    await asyncio.wait_for(task, timeout=0.5)
    assert connection.closed
    assert provider.close_calls >= 1

    provider.release.set()
    await provider.events_queue.put(ConversationAudioChunk(b"\x00\x00"))
    await asyncio.sleep(0)
