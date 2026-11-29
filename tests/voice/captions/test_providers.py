import asyncio
import base64
from dataclasses import replace
import json

import pytest
from websockets.datastructures import Headers
from websockets.exceptions import InvalidStatus
from websockets.http11 import Response

from app.services.voice.realtime_caption.models import (
    CaptionEndOfUtterance,
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionTranscriptSnapshot,
    FunAsrCaptionSettings,
    VoxtralCaptionSettings,
    XfyunCaptionSettings,
)
from app.services.voice.realtime_caption.providers._connection import (
    FixedEndpointConnect,
)
from app.services.voice.realtime_caption.providers.fun_asr import (
    FunAsrRealtimeCaptionAdapter,
)
from app.services.voice.realtime_caption.providers.voxtral import (
    VoxtralRealtimeCaptionAdapter,
)
from app.services.voice.realtime_caption.providers.xfyun import (
    XfyunPcmFrameSender,
    build_end_message,
    build_ws_url,
    extract_snapshot,
)
from app.services.voice.shared.errors import (
    ProviderProtocolError,
    ProviderUnavailableError,
)
from app.services.voice.shared.profiles import ProviderSessionMetadata


class FakeUpstream:
    def __init__(self) -> None:
        self.sent: list[object] = []
        self.incoming: asyncio.Queue[object] = asyncio.Queue()
        self.closed = False

    async def send(self, message):
        self.sent.append(message)

    async def close(self):
        self.closed = True

    def __aiter__(self):
        return self

    async def __anext__(self):
        item = await self.incoming.get()
        if item is StopAsyncIteration:
            raise StopAsyncIteration
        return item

    async def emit(self, payload):
        await self.incoming.put(
            payload if isinstance(payload, bytes) else json.dumps(payload)
        )


def metadata():
    return ProviderSessionMetadata(
        session_id="cap_s_test",
        trace_id="trace",
        user_id="user-1",
        profile_id="realtime-caption-default",
        secret_ref="test-secret",
    )


async def collect_until_terminal(session):
    events = []
    async for event in session.events():
        events.append(event)
        if isinstance(event, CaptionProviderTerminal):
            break
    return events


@pytest.mark.asyncio
async def test_voxtral_adapter_keeps_provider_protocol_behind_the_seam():
    upstream = FakeUpstream()

    async def connect(*_args, **_kwargs):
        return upstream

    session = await VoxtralRealtimeCaptionAdapter(connect=connect).open(
        VoxtralCaptionSettings(
            upstream_url="ws://worker.test/ws",
            api_key="server-secret",
            model="voxtral-test",
            proxy=None,
        ),
        metadata(),
    )
    await session.send_audio(b"\x01\x00")
    append = json.loads(str(upstream.sent[-1]))
    assert append == {
        "type": "input_audio_buffer.append",
        "audio": base64.b64encode(b"\x01\x00").decode("ascii"),
    }

    collector = asyncio.create_task(collect_until_terminal(session))
    await upstream.emit({"type": "transcription.delta", "delta": "What"})
    await upstream.emit({"type": "transcription.delta", "delta": " phrase"})
    await upstream.emit({"type": "transcription.done", "text": "What phrase?"})
    events = await asyncio.wait_for(collector, timeout=1)
    assert events == [
        CaptionTranscriptSnapshot("What"),
        CaptionTranscriptSnapshot("What phrase"),
        CaptionTranscriptFinal("What phrase?"),
        CaptionProviderTerminal(),
    ]
    await session.close()


@pytest.mark.asyncio
async def test_consent_bound_fun_asr_waits_for_task_ready_before_returning():
    run_task_sent = asyncio.Event()

    class Upstream(FakeUpstream):
        async def send(self, message):
            await super().send(message)
            run_task_sent.set()

    upstream = Upstream()
    endpoint = (
        "wss://socket-fixture.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference"
    )

    async def connect(url, **kwargs):
        assert url == endpoint
        assert kwargs["additional_headers"] == {"Authorization": "Bearer fixture-only"}
        return upstream

    adapter = FunAsrRealtimeCaptionAdapter(connect=connect, consent_bound=True)
    opening = asyncio.create_task(
        adapter.open(
            FunAsrCaptionSettings(
                api_key="fixture-only",
                model="fun-asr-realtime",
                audio_format="pcm",
                sample_rate_hz=16000,
                proxy=None,
                upstream_url=endpoint,
            ),
            metadata(),
        )
    )
    try:
        await asyncio.wait_for(run_task_sent.wait(), timeout=1)
        assert not opening.done()
        await upstream.emit({"header": {"event": "task-started"}})
        session = await asyncio.wait_for(opening, timeout=1)
        await session.close()
    finally:
        if not opening.done():
            opening.cancel()
            await asyncio.gather(opening, return_exceptions=True)


@pytest.mark.asyncio
async def test_consent_bound_fun_asr_propagates_rejection_before_task_started():
    upstream = FakeUpstream()
    await upstream.emit({"header": {"event": "task-failed"}})

    async def connect(*_args, **_kwargs):
        return upstream

    adapter = FunAsrRealtimeCaptionAdapter(connect=connect, consent_bound=True)
    with pytest.raises(ProviderProtocolError):
        await asyncio.wait_for(
            adapter.open(
                FunAsrCaptionSettings(
                    "fixture-key", "fun-asr-realtime", "pcm", 16_000, None
                ),
                metadata(),
            ),
            timeout=1,
        )
    assert upstream.closed


@pytest.mark.asyncio
async def test_fun_asr_rechecks_queued_pcm_after_provider_becomes_ready():
    upstream = FakeUpstream()
    revoked = False
    checked = asyncio.Event()

    async def authorize():
        if revoked:
            checked.set()
            raise PermissionError("retired")

    async def connect(*_args, **_kwargs):
        return upstream

    session = await FunAsrRealtimeCaptionAdapter(connect=connect).open(
        FunAsrCaptionSettings("fixture-key", "fun-asr-realtime", "pcm", 16_000, None),
        replace(metadata(), before_buffered_audio_send=authorize),
    )
    try:
        frame = asyncio.create_task(session.send_audio(b"\x01\x00"))
        await asyncio.sleep(0)  # The frame is waiting for task-started.
        revoked = True
        await upstream.emit({"header": {"event": "task-started"}})
        with pytest.raises(PermissionError, match="retired"):
            await asyncio.wait_for(frame, timeout=1)
        assert checked.is_set()
        assert all(isinstance(message, str) for message in upstream.sent)
    finally:
        await session.close()


def test_caption_transport_does_not_follow_websocket_redirect():
    connect = FixedEndpointConnect("wss://initial.invalid/ws", proxy=None)
    redirect = InvalidStatus(
        Response(
            307, "Temporary Redirect", Headers({"Location": "wss://other.invalid/ws"})
        )
    )
    assert connect.process_redirect(redirect) is redirect


@pytest.mark.asyncio
async def test_fun_asr_redacts_connection_failure():
    async def connect(_url, **kwargs):
        raise RuntimeError(kwargs["additional_headers"]["Authorization"])

    adapter = FunAsrRealtimeCaptionAdapter(connect=connect)
    with pytest.raises(ProviderUnavailableError) as error:
        await adapter.open(
            FunAsrCaptionSettings(
                "fixture-key", "fun-asr-realtime", "pcm", 16_000, None
            ),
            metadata(),
        )
    assert "fixture-key" not in str(error.value)
    assert error.value.__cause__ is None and error.value.__suppress_context__


@pytest.mark.asyncio
async def test_fun_asr_adapter_maps_sentence_snapshots_and_endpoints():
    upstream = FakeUpstream()

    async def connect(*_args, **_kwargs):
        return upstream

    session = await FunAsrRealtimeCaptionAdapter(connect=connect).open(
        FunAsrCaptionSettings(
            api_key="server-secret",
            model="fun-asr-realtime",
            audio_format="pcm",
            sample_rate_hz=16000,
            proxy=None,
        ),
        metadata(),
    )
    run_task = json.loads(str(upstream.sent[0]))
    task_id = run_task["header"]["task_id"]
    collector = asyncio.create_task(collect_until_terminal(session))
    await upstream.emit({"header": {"event": "task-started"}})
    await asyncio.sleep(0)
    await session.send_audio(b"\x01\x00")
    assert upstream.sent[-1] == b"\x01\x00"
    await upstream.emit(
        {
            "header": {"event": "result-generated"},
            "payload": {
                "output": {"sentence": {"text": "What does", "sentence_end": False}}
            },
        }
    )
    await upstream.emit(
        {
            "header": {"event": "result-generated"},
            "payload": {
                "output": {
                    "sentence": {"text": "What does this mean?", "sentence_end": True}
                }
            },
        }
    )
    await session.finish_input()
    finish = json.loads(str(upstream.sent[-1]))
    assert finish["header"] == {
        "action": "finish-task",
        "task_id": task_id,
        "streaming": "duplex",
    }
    await upstream.emit({"header": {"event": "task-finished"}})
    events = await asyncio.wait_for(collector, timeout=1)
    assert events == [
        CaptionTranscriptSnapshot("What does"),
        CaptionTranscriptFinal("What does this mean?"),
        CaptionEndOfUtterance(),
        CaptionProviderTerminal(),
    ]
    await session.close()


def xfyun_settings():
    return XfyunCaptionSettings(
        upstream_url="wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1",
        app_id="app-id",
        access_key_id="access-id",
        access_key_secret="access-secret",
        audio_encoding="pcm_s16le",
        language="autodialect",
        sample_rate_hz=16000,
        proxy=None,
    )


def test_xfyun_adapter_signs_urls_and_preserves_replacement_snapshots():
    assert build_ws_url(
        xfyun_settings(),
        uuid_value="session-1",
        utc_value="2026-05-07T12:34:56+0800",
    ) == (
        "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1"
        "?accessKeyId=access-id"
        "&appId=app-id"
        "&audio_encode=pcm_s16le"
        "&lang=autodialect"
        "&samplerate=16000"
        "&utc=2026-05-07T12%3A34%3A56%2B0800"
        "&uuid=session-1"
        "&signature=b9g8uGdOolgWlmimmSERm8fKaqs%3D"
    )
    corrected_payload = {
        "data": {
            "ls": False,
            "cn": {
                "st": {
                    "rt": [
                        {
                            "ws": [
                                {"cw": [{"w": "I want a pizza"}]},
                            ]
                        }
                    ]
                }
            },
        }
    }
    assert extract_snapshot(corrected_payload) == ("I want a pizza", False)
    assert json.loads(build_end_message("sid-1")) == {
        "end": True,
        "sessionId": "sid-1",
    }


@pytest.mark.asyncio
async def test_xfyun_pcm_sender_reframes_and_flushes_audio():
    upstream = FakeUpstream()
    sender = XfyunPcmFrameSender(
        upstream,
        frame_size=4,
        frame_interval_seconds=0,
    )
    await sender.append(b"abc")
    await sender.append(b"def")
    await sender.flush_final()
    assert upstream.sent == [b"abcd", b"ef"]
