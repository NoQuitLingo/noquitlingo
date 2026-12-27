"""Offline Live Interactions wire checks; never open a real provider socket."""

import asyncio
import base64
import json
from unittest.mock import AsyncMock

import pytest

from app.config import settings
from app.services.assistant.catalog import CATALOG, failure
from app.services.assistant.configured import available_models, open_live_session
from app.services.assistant.provider import Requested
from app.services.voice.realtime_caption.providers import _connection
from app.services.voice.realtime_conversation.models import (
    ConversationAudioChunk,
    ConversationTranscriptDelta,
    ConversationUsage,
)
from app.services.voice.shared.errors import (
    ProviderRateLimitedError,
    ProviderUnavailableError,
)

MODEL = "gemini-live-duplex-1"


class Socket:
    def __init__(self):
        self.incoming = asyncio.Queue()
        self.audio = asyncio.Queue()
        self.controls = []
        self.closed = False

    def push(self, *events):
        self.incoming.put_nowait(json.dumps({"events": events}))

    async def recv(self):
        return await self.incoming.get()

    async def send(self, raw):
        event = json.loads(raw)
        if event["event_type"] == "input.audio.append":
            self.audio.put_nowait(base64.b64decode(event["data"]))
        else:
            self.controls.append(event)
        if event["event_type"] == "interaction.complete":
            self.push(
                {
                    "event_type": "interaction.completed",
                    "usage": {
                        "total_audio_seconds": 4,
                        "total_audio_video_seconds": 2,
                    },
                }
            )

    async def close(self):
        self.closed = True


@pytest.fixture
def sockets(monkeypatch):
    monkeypatch.setattr(settings, "USAGE_ENFORCEMENT", "self_hosted")
    monkeypatch.setattr(settings, "LIVE_ASSISTANT_ENABLED_MODELS", [MODEL])
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "synthetic")
    first, second = Socket(), Socket()
    connect = AsyncMock(side_effect=[first, second])
    monkeypatch.setattr(_connection, "FixedEndpointConnect", connect)
    return first, second, connect


async def start():
    return await open_live_session(
        "gemini",
        "7",
        {"read_context": CATALOG["read_context"]},
        models=available_models("7")[MODEL],
    )


@pytest.mark.asyncio
async def test_voice_camera_and_overlapping_captions_use_one_interaction(sockets):
    first, _, connect = sockets
    first.push({"event_type": "interaction.created", "interaction_id": "private"})
    session = await start()
    try:
        assert (
            connect.await_args.args[0]
            == "wss://generativelanguage.googleapis.com/v1beta/interactions/live"
        )
        assert connect.await_args.kwargs["additional_headers"] == {
            "x-goog-api-key": "synthetic"
        }
        (create,) = first.controls
        assert create["model"] == MODEL and create["store"] is False
        assert [t["name"] for t in create["tools"]] == ["read_context"]
        async with asyncio.timeout(2):
            assert await first.audio.get() == bytes(3200)
            await session.send_audio(b"\x01\x00" * 1600)
            assert await first.audio.get() == b"\x01\x00" * 1600
            await session.finish_input()
            assert await first.audio.get() == bytes(3200)
            await session.send_image(b"jpeg")
            assert first.controls[1:] == [
                {
                    "event_type": "input.video.append",
                    "mime_type": "image/jpeg",
                    "data": "anBlZw==",
                }
            ]
            first.push(
                {
                    "event_type": "output.transcript.start",
                    "source": "user",
                    "transcript_id": "u",
                },
                {
                    "event_type": "output.transcript.delta",
                    "transcription_type": "interim",
                    "transcript_id": "u",
                    "text": "draft",
                },
                {
                    "event_type": "output.transcript.start",
                    "source": "model",
                    "transcript_id": "a",
                },
                {
                    "event_type": "output.transcript.delta",
                    "transcript_id": "a",
                    "text": "Good",
                },
                {"event_type": "output.audio.append", "data": "AQACAA=="},
                {
                    "event_type": "output.transcript.delta",
                    "transcript_id": "u",
                    "text": "Yes",
                },
                {
                    "event_type": "output.transcript.delta",
                    "transcript_id": "a",
                    "text": " morning",
                },
            )
            reader = session.events()
            answer, audio, learner, tail = [await anext(reader) for _ in range(4)]
            assert audio == ConversationAudioChunk(b"\x01\x00\x02\x00")
            assert learner.role == "user" and learner.text == "Yes"
            assert answer.role == "assistant" and answer.text == "Good"
            assert tail == ConversationTranscriptDelta(
                "assistant", " morning", answer.utterance_id
            )
            assert answer.utterance_id and learner.utterance_id != answer.utterance_id
    finally:
        totals = await session.close()
    assert first.closed and session.finalized and totals["duration_ms"] == 6000


@pytest.mark.asyncio
async def test_requested_drain_reattaches_without_replaying_calls_or_adding_cumulative_usage(
    sockets,
):
    first, second, _ = sockets
    call = {
        "event_type": "function_call",
        "name": "read_context",
        "call_id": "one",
        "arguments": {},
    }
    status = {
        "event_type": "interaction.status_update",
        "usage": {"total_audio_seconds": 3},
    }
    first.push(
        {"event_type": "interaction.created", "interaction_id": "private"},
        call,
        status,
        {"event_type": "interaction.requires_reconnection"},
    )
    second.push(
        {"event_type": "interaction.connected"},
        call,
        status,
        {"event_type": "output.audio.append", "data": "AQA="},
    )
    session = await start()
    try:
        async with asyncio.timeout(2):
            reader = session.events()
            request = await anext(reader)
            assert request == Requested("one", "read_context", {})
            assert (await anext(reader)).quantities["duration_ms"] == 3000
            assert await anext(reader) == ConversationAudioChunk(b"\x01\x00")
            assert first.closed
            await session.submit(request, failure("denied", "not_admitted"))
            await session.replace_tools(1, {})
            assert second.controls == [
                {"event_type": "interaction.connect", "id": "private"},
                {
                    "event_type": "function_result",
                    "name": "read_context",
                    "call_id": "one",
                    "is_error": True,
                    "result": {"status": "denied", "code": "not_admitted"},
                },
                {"event_type": "interaction.update", "tools": []},
            ]
            second.push(
                {
                    "event_type": "interaction.status_update",
                    "usage": {"total_audio_seconds": 4},
                }
            )
            assert await anext(reader) == ConversationUsage(
                {"duration_ms": 1000, "audio_duration_ms": 1000}
            )
    finally:
        totals = await session.close()
    assert totals["duration_ms"] == 6000 and second.closed


@pytest.mark.asyncio
async def test_mute_during_rotation_discards_buffered_mic_audio(sockets, monkeypatch):
    first, second, _ = sockets
    first.push({"event_type": "interaction.created", "interaction_id": "private"})
    session = await start()
    pacing = asyncio.Event()
    send = session._send

    async def observe_send(kind, **payload):
        if kind == "input.audio.append" and second.controls:
            pacing.set()
        await send(kind, **payload)

    try:
        async with asyncio.timeout(2), asyncio.TaskGroup() as tasks:
            await first.audio.get()
            monkeypatch.setattr(session, "_send", observe_send)
            await session.send_audio(b"\x01\0" * 1600)
            first.push({"event_type": "interaction.requires_reconnection"})
            reader = tasks.create_task(anext(session.events()))

            # Hold the connect ack until a paced write is waiting behind rotation.
            await pacing.wait()
            await session.send_audio(b"\x02\0" * 1600)
            await session.finish_input()
            await session.send_audio(b"\x03\0" * 1600)  # Late packet still in transit.
            second.push({"event_type": "interaction.connected"})
            assert await second.audio.get() == bytes(3200)
            fresh = b"\x04\0" * 1600
            await session.send_audio(fresh)
            assert await second.audio.get() == fresh
            reader.cancel()
    finally:
        await session.close()


@pytest.mark.asyncio
async def test_backlog_stays_live_and_missing_final_usage_is_not_a_receipt(sockets):
    first, _, _ = sockets
    burst = b"\x01\0" * 24000 + b"\x02\0" * 6000
    first.push(
        {"event_type": "interaction.created", "interaction_id": "private"},
        {"event_type": "output.audio.append", "data": base64.b64encode(burst).decode()},
        {
            "event_type": "interaction.status_update",
            "usage": {"total_audio_seconds": 5},
        },
        {"event_type": "interaction.completed"},
    )
    session = await start()
    try:
        reader = session.events()
        assert await anext(reader) == ConversationAudioChunk(b"\x02\0" * 2400)
        assert (await anext(reader)).quantities["duration_ms"] == 5000
    finally:
        totals = await session.close()
    assert first.closed and not session.finalized and totals is None


@pytest.mark.asyncio
async def test_rotation_rechecks_model_grant(sockets, monkeypatch):
    first, _, connect = sockets
    first.push(
        {"event_type": "interaction.created", "interaction_id": "private"},
        {"event_type": "interaction.requires_reconnection"},
    )
    session = await start()
    monkeypatch.setattr(settings, "LIVE_ASSISTANT_ENABLED_MODELS", [])
    try:
        with pytest.raises(ProviderUnavailableError):
            await anext(session.events())
        connect.assert_awaited_once()
    finally:
        await session.close()


@pytest.mark.asyncio
async def test_rejected_setup_closes_socket_without_exposing_error(sockets):
    first, _, _ = sockets
    first.push({"event_type": "error", "error": {"code": 429, "message": "private"}})
    with pytest.raises(ProviderRateLimitedError) as exc:
        await start()
    assert first.closed and "private" not in str(exc.value)
