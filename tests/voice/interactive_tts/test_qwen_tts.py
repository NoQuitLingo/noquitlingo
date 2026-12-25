import asyncio
import base64
import json

import pytest

from app.services.voice.shared.errors import ProviderAuthError, ProviderOutputError
from app.services.voice.speech_synthesis.interactive.models import (
    CancellationSignal,
    InteractiveTTSUtterance,
    ProviderSessionMetadata,
    QwenRegion,
    QwenTTSRealtimeSettings,
)
from app.services.voice.speech_synthesis.interactive.qwen_tts import (
    QwenTTSRealtimeAdapter,
    build_qwen_session_finish,
    build_qwen_session_update,
    build_qwen_text_append,
)

PCM = b"\x01\x00" * 32


class ConnectionClosed(Exception):
    pass


class ReactiveQwenSocket:
    def __init__(self, *, invalid_audio=False, auth_error=False):
        self.close_code = None
        self.sent: list[dict] = []
        self.incoming = asyncio.Queue()
        self.closed = False
        self.invalid_audio = invalid_audio
        self.auth_error = auth_error
        self.incoming.put_nowait(json.dumps({"type": "session.created"}))

    async def send(self, message):
        payload = json.loads(message)
        self.sent.append(payload)
        message_type = payload["type"]
        if message_type == "session.update":
            if self.auth_error:
                self.incoming.put_nowait(
                    json.dumps(
                        {
                            "type": "error",
                            "error": {
                                "code": "invalid_api_key",
                                "message": "secret provider payload",
                            },
                        }
                    )
                )
            else:
                self.incoming.put_nowait(json.dumps({"type": "session.updated"}))
        elif message_type == "input_text_buffer.append":
            delta = (
                "not-base64" if self.invalid_audio else base64.b64encode(PCM).decode()
            )
            self.incoming.put_nowait(
                json.dumps({"type": "response.audio.delta", "delta": delta})
            )
        elif message_type == "session.finish":
            self.incoming.put_nowait(json.dumps({"type": "response.done"}))
            self.incoming.put_nowait(json.dumps({"type": "session.finished"}))

    async def recv(self):
        item = await self.incoming.get()
        if isinstance(item, BaseException):
            raise item
        return item

    async def close(self, code=1000, reason=""):
        if self.closed:
            return
        self.closed = True
        self.close_code = code
        self.incoming.put_nowait(ConnectionClosed())


class QwenConnectFactory:
    def __init__(self, socket_factory=ReactiveQwenSocket):
        self.socket_factory = socket_factory
        self.calls = []
        self.sockets = []

    async def __call__(self, url, **kwargs):
        socket = self.socket_factory()
        self.calls.append((url, kwargs))
        self.sockets.append(socket)
        return socket


def settings():
    return QwenTTSRealtimeSettings(
        region=QwenRegion.INTERNATIONAL,
        workspace_id="workspace-1",
        model="qwen-tts-realtime",
        voice="Cherry",
        instructions="Speak warmly.",
        optimize_instructions=True,
    )


def metadata():
    return ProviderSessionMetadata(
        session_id="tts_s_1",
        trace_id="trace-1",
        user_id="user-1",
        profile_id="qwen-default",
        secret_ref="env:DASHSCOPE_API_KEY",
    )


def request(index=1):
    return InteractiveTTSUtterance(
        internal_utterance_id=f"tts_u_{index}",
        trace_id=f"trace-{index}",
        locale="en-US",
    )


async def text_chunks(*chunks):
    for chunk in chunks:
        yield chunk
        await asyncio.sleep(0)


async def one_chunk_then_wait(chunk):
    yield chunk
    await asyncio.Event().wait()


@pytest.mark.asyncio
async def test_qwen_maps_incremental_text_to_server_commit_session_and_pcm_audio():
    connect_factory = QwenConnectFactory()
    adapter = QwenTTSRealtimeAdapter(
        api_key="dash-secret",
        connect_factory=connect_factory,
    )
    session = await adapter.open(settings(), metadata())
    cancellation = CancellationSignal.create()

    audio = [
        chunk
        async for chunk in session.stream_utterance(
            request(),
            text_chunks("Hello ", "world."),
            cancellation,
        )
    ]

    assert audio == [PCM, PCM]
    socket = connect_factory.sockets[0]
    assert [event["type"] for event in socket.sent] == [
        "session.update",
        "input_text_buffer.append",
        "input_text_buffer.append",
        "session.finish",
    ]
    assert socket.sent[0]["session"] == {
        "mode": "server_commit",
        "voice": "Cherry",
        "response_format": "pcm",
        "sample_rate": 24000,
        "optimize_instructions": True,
        "instructions": "Speak warmly.",
    }
    assert socket.sent[1]["text"] == "Hello "
    assert socket.closed is True

    url, options = connect_factory.calls[0]
    assert url == (
        "wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=qwen-tts-realtime"
    )
    assert options["additional_headers"] == {
        "Authorization": "Bearer dash-secret",
        "X-DashScope-WorkSpace": "workspace-1",
    }


@pytest.mark.asyncio
async def test_qwen_interruption_closes_and_discards_active_upstream_stream():
    connect_factory = QwenConnectFactory()
    adapter = QwenTTSRealtimeAdapter(
        api_key="dash-secret",
        connect_factory=connect_factory,
    )
    session = await adapter.open(settings(), metadata())
    cancellation = CancellationSignal.create()
    received = []

    async for chunk in session.stream_utterance(
        request(),
        one_chunk_then_wait("interrupt me"),
        cancellation,
    ):
        received.append(chunk)
        cancellation.cancel("user_interrupt")

    socket = connect_factory.sockets[0]
    assert received == [PCM]
    assert socket.closed is True
    assert "session.finish" not in [event["type"] for event in socket.sent]

    # A later NoQuitLingo utterance opens a fresh upstream stream; stale bytes cannot leak.
    second_audio = [
        chunk
        async for chunk in session.stream_utterance(
            request(2),
            text_chunks("second"),
            CancellationSignal.create(),
        )
    ]
    assert second_audio == [PCM]
    assert len(connect_factory.sockets) == 2


@pytest.mark.asyncio
async def test_qwen_invalid_audio_is_mapped_without_raw_provider_payload():
    connect_factory = QwenConnectFactory(
        socket_factory=lambda: ReactiveQwenSocket(invalid_audio=True)
    )
    adapter = QwenTTSRealtimeAdapter(
        api_key="dash-secret",
        connect_factory=connect_factory,
    )
    session = await adapter.open(settings(), metadata())

    with pytest.raises(ProviderOutputError) as exc_info:
        _ = [
            chunk
            async for chunk in session.stream_utterance(
                request(),
                text_chunks("hello"),
                CancellationSignal.create(),
            )
        ]

    assert exc_info.value.code == "provider_output_invalid"
    assert exc_info.value.safe_message == "The speech provider returned invalid audio."


@pytest.mark.asyncio
async def test_qwen_auth_error_is_sanitized_and_close_is_idempotent():
    connect_factory = QwenConnectFactory(
        socket_factory=lambda: ReactiveQwenSocket(auth_error=True)
    )
    adapter = QwenTTSRealtimeAdapter(
        api_key="dash-secret",
        connect_factory=connect_factory,
    )
    session = await adapter.open(settings(), metadata())

    with pytest.raises(ProviderAuthError) as exc_info:
        _ = [
            chunk
            async for chunk in session.stream_utterance(
                request(),
                text_chunks("hello"),
                CancellationSignal.create(),
            )
        ]

    assert exc_info.value.safe_message == "The speech provider could not be authorized."
    assert "secret provider payload" not in str(exc_info.value)
    await session.close()
    await session.close()


def test_qwen_event_builders_keep_vendor_commands_inside_adapter():
    update = build_qwen_session_update(settings())
    append = build_qwen_text_append("hello")
    finish = build_qwen_session_finish()

    assert update["type"] == "session.update"
    assert append["type"] == "input_text_buffer.append"
    assert finish["type"] == "session.finish"
    assert all(
        event["event_id"].startswith("event_") for event in (update, append, finish)
    )
