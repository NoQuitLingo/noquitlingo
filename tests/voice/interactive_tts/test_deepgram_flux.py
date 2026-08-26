import asyncio
import json
from urllib.parse import parse_qs, urlparse

import pytest

from app.services.voice.shared.errors import ProviderProtocolError
from app.services.voice.speech_synthesis.interactive.deepgram_flux import (
    DeepgramFluxTTSAdapter,
    build_deepgram_close,
    build_deepgram_flush,
    build_deepgram_interrupt,
    build_deepgram_speak,
)
from app.services.voice.speech_synthesis.interactive.models import (
    CancellationSignal,
    DeepgramFluxTTSSettings,
    InteractiveTTSUtterance,
    ProviderSessionMetadata,
)

PCM = b"\x02\x00" * 32


class ConnectionClosed(Exception):
    pass


class ReactiveDeepgramSocket:
    def __init__(self, *, malformed_terminal=False):
        self.close_code = None
        self.sent: list[dict] = []
        self.incoming = asyncio.Queue()
        self.closed = False
        self.malformed_terminal = malformed_terminal
        self.incoming.put_nowait(json.dumps({"type": "Connected"}))

    async def send(self, message):
        payload = json.loads(message)
        self.sent.append(payload)
        message_type = payload["type"]
        if message_type == "Speak":
            self.incoming.put_nowait(PCM)
        elif message_type == "Flush":
            self.incoming.put_nowait(json.dumps({"type": "Flushed"}))
            if self.malformed_terminal:
                self.incoming.put_nowait("not-json")
            else:
                # Flushed isn't terminal; final audio may precede SpeechMetadata.
                self.incoming.put_nowait(PCM)
                self.incoming.put_nowait(
                    json.dumps(
                        {
                            "type": "SpeechMetadata",
                            "speech_id": "dg_sp_123456789abc",
                        }
                    )
                )
        elif message_type == "Interrupt":
            # Weak/late bytes are realistic even though Flux has a strong interrupt.
            self.incoming.put_nowait(PCM)
            self.incoming.put_nowait(
                json.dumps(
                    {
                        "type": "SpeechInterrupted",
                        "text_spoken": "internal-only",
                        "text_remaining": "internal-only",
                    }
                )
            )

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


class BufferedDeepgramSocket(ReactiveDeepgramSocket):
    def __init__(self):
        super().__init__()
        self.speak_sent = asyncio.Event()

    async def send(self, message):
        payload = json.loads(message)
        self.sent.append(payload)
        if payload["type"] == "Speak":
            self.speak_sent.set()
            self.incoming.put_nowait(json.dumps({"type": "SpeechStarted"}))


class DeepgramConnectFactory:
    def __init__(self, socket_factory=ReactiveDeepgramSocket):
        self.socket_factory = socket_factory
        self.calls = []
        self.sockets = []

    async def __call__(self, url, **kwargs):
        socket = self.socket_factory()
        self.calls.append((url, kwargs))
        self.sockets.append(socket)
        return socket


def settings():
    return DeepgramFluxTTSSettings(
        model="flux-haley-en",
        sample_rate_hz=24000,
        speed=1.1,
        expressivity=2,
    )


def test_deepgram_v2_settings_require_flux_voice_and_current_control_ranges():
    with pytest.raises(ValueError, match="Flux TTS model"):
        DeepgramFluxTTSSettings(model="aura-2-thalia-en")

    for expressivity in (-2, 0, 2):
        configured = DeepgramFluxTTSSettings(
            model="flux-haley-en",
            expressivity=expressivity,
        )
        assert configured.expressivity == expressivity

    for unsupported_speed in (0.8, 1.01, 1.2):
        with pytest.raises(ValueError, match="Deepgram speed"):
            DeepgramFluxTTSSettings(
                model="flux-haley-en",
                speed=unsupported_speed,
            )


def metadata():
    return ProviderSessionMetadata(
        session_id="tts_s_1",
        trace_id="trace-1",
        user_id="user-1",
        profile_id="deepgram-default",
        secret_ref="env:DEEPGRAM_API_KEY",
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


async def collect_audio(session, utterance, source, cancellation):
    return [
        chunk
        async for chunk in session.stream_utterance(
            utterance,
            source,
            cancellation,
        )
    ]


@pytest.mark.asyncio
async def test_deepgram_maps_speak_flush_and_reuses_clean_flux_connection():
    connect_factory = DeepgramConnectFactory()
    adapter = DeepgramFluxTTSAdapter(
        api_key="deepgram-secret",
        connect_factory=connect_factory,
    )
    session = await adapter.open(settings(), metadata())

    first_audio = [
        chunk
        async for chunk in session.stream_utterance(
            request(),
            text_chunks("Hello ", "world."),
            CancellationSignal.create(),
        )
    ]
    second_audio = [
        chunk
        async for chunk in session.stream_utterance(
            request(2),
            text_chunks("Second turn."),
            CancellationSignal.create(),
        )
    ]

    assert first_audio == [PCM, PCM, PCM]
    assert second_audio == [PCM, PCM]
    assert len(connect_factory.sockets) == 1
    socket = connect_factory.sockets[0]
    assert [event["type"] for event in socket.sent] == [
        "Speak",
        "Speak",
        "Flush",
        "Speak",
        "Flush",
    ]
    assert socket.sent[0]["text"] == "Hello "

    url, options = connect_factory.calls[0]
    parsed = urlparse(url)
    assert parsed.scheme == "wss"
    assert parsed.netloc == "api.deepgram.com"
    assert parsed.path == "/v2/speak"
    assert parse_qs(parsed.query) == {
        "model": ["flux-haley-en"],
        "encoding": ["linear16"],
        "sample_rate": ["24000"],
        "speed": ["1.1"],
        "expressivity": ["2"],
    }
    assert options["additional_headers"] == {"Authorization": "Token deepgram-secret"}

    await session.close()
    await session.close()
    assert socket.sent[-1] == {"type": "Close"}
    assert socket.closed is True


@pytest.mark.asyncio
async def test_deepgram_interrupt_suppresses_late_audio_until_clean_terminal():
    connect_factory = DeepgramConnectFactory()
    adapter = DeepgramFluxTTSAdapter(
        api_key="deepgram-secret",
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
    assert [event["type"] for event in socket.sent] == ["Speak", "Interrupt"]
    assert socket.closed is False

    # SpeechInterrupted makes the same credential-bound socket reusable.
    second_audio = [
        chunk
        async for chunk in session.stream_utterance(
            request(2),
            text_chunks("new turn"),
            CancellationSignal.create(),
        )
    ]
    assert second_audio == [PCM, PCM]
    assert len(connect_factory.sockets) == 1
    await session.close()


@pytest.mark.asyncio
async def test_deepgram_cancel_before_audio_discards_buffered_connection():
    created = 0

    def socket_factory():
        nonlocal created
        created += 1
        if created == 1:
            return BufferedDeepgramSocket()
        return ReactiveDeepgramSocket()

    connect_factory = DeepgramConnectFactory(socket_factory=socket_factory)
    adapter = DeepgramFluxTTSAdapter(
        api_key="deepgram-secret",
        connect_factory=connect_factory,
    )
    session = await adapter.open(settings(), metadata())
    cancellation = CancellationSignal.create()
    first_turn = asyncio.create_task(
        collect_audio(
            session,
            request(),
            one_chunk_then_wait("buffered turn"),
            cancellation,
        )
    )

    while not connect_factory.sockets:
        await asyncio.sleep(0)
    first_socket = connect_factory.sockets[0]
    assert isinstance(first_socket, BufferedDeepgramSocket)
    await asyncio.wait_for(first_socket.speak_sent.wait(), timeout=1)
    cancellation.cancel("cancel_before_audio")

    assert await asyncio.wait_for(first_turn, timeout=1) == []
    assert [event["type"] for event in first_socket.sent] == ["Speak"]
    assert first_socket.closed is True

    recovered = [
        chunk
        async for chunk in session.stream_utterance(
            request(2),
            text_chunks("recovered"),
            CancellationSignal.create(),
        )
    ]
    assert recovered == [PCM, PCM]
    assert len(connect_factory.sockets) == 2
    await session.close()


@pytest.mark.asyncio
async def test_deepgram_maps_rejected_handshake_configuration_to_protocol_error():
    class RejectedHandshake(Exception):
        response = type("Response", (), {"status_code": 400})()

    async def rejected_connect(_url, **_kwargs):
        raise RejectedHandshake()

    adapter = DeepgramFluxTTSAdapter(
        api_key="deepgram-secret",
        connect_factory=rejected_connect,
    )
    session = await adapter.open(settings(), metadata())

    with pytest.raises(ProviderProtocolError):
        _ = [
            chunk
            async for chunk in session.stream_utterance(
                request(),
                text_chunks("rejected"),
                CancellationSignal.create(),
            )
        ]


@pytest.mark.asyncio
async def test_deepgram_protocol_failure_discards_connection_before_next_utterance():
    created = 0

    def socket_factory():
        nonlocal created
        created += 1
        return ReactiveDeepgramSocket(malformed_terminal=created == 1)

    connect_factory = DeepgramConnectFactory(socket_factory=socket_factory)
    adapter = DeepgramFluxTTSAdapter(
        api_key="deepgram-secret",
        connect_factory=connect_factory,
    )
    session = await adapter.open(settings(), metadata())

    with pytest.raises(ProviderProtocolError):
        _ = [
            chunk
            async for chunk in session.stream_utterance(
                request(),
                text_chunks("bad turn"),
                CancellationSignal.create(),
            )
        ]
    assert connect_factory.sockets[0].closed is True

    audio = [
        chunk
        async for chunk in session.stream_utterance(
            request(2),
            text_chunks("recovered"),
            CancellationSignal.create(),
        )
    ]
    assert audio == [PCM, PCM]
    assert len(connect_factory.sockets) == 2
    await session.close()


def test_deepgram_event_builders_keep_provider_verbs_inside_adapter():
    assert build_deepgram_speak("hello") == {"type": "Speak", "text": "hello"}
    assert build_deepgram_flush() == {"type": "Flush"}
    assert build_deepgram_interrupt() == {"type": "Interrupt"}
    assert build_deepgram_close() == {"type": "Close"}
