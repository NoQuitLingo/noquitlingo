import asyncio
import json
import uuid

import pytest

from app.services.voice.shared.errors import ProviderUnavailableError, VoiceError
from app.services.voice.shared.profiles import SafeVoiceProfile
from app.services.voice.speech_synthesis.interactive.models import (
    DeepgramFluxTTSSettings,
    ResolvedInteractiveTTSProfile,
)
from app.services.voice.speech_synthesis.interactive.module import (
    InteractiveSpeechSynthesisModule,
    InteractiveTTSLimits,
)
from app.services.voice.speech_synthesis.interactive.registry import (
    InteractiveTTSRegistry,
)

PCM_FRAME = b"\x01\x00" * 960
PROFILE_ID = "fake-interactive-default"


class ClientDisconnected(Exception):
    pass


class FakeConnection:
    def __init__(self):
        self.incoming = asyncio.Queue()
        self.frames: list[tuple[str, object]] = []
        self.close_calls: list[tuple[int, str]] = []
        self.concurrent_send_detected = False
        self._sending = False

    async def receive_text(self):
        item = await self.incoming.get()
        if isinstance(item, BaseException):
            raise item
        return item

    async def send_json(self, payload):
        await self._record("json", payload)

    async def send_bytes(self, payload):
        await self._record("binary", payload)

    async def close(self, code=1000, reason=""):
        self.close_calls.append((code, reason))

    async def _record(self, kind, payload):
        if self._sending:
            self.concurrent_send_detected = True
        self._sending = True
        await asyncio.sleep(0)
        self.frames.append((kind, payload))
        self._sending = False

    def push(self, payload):
        if isinstance(payload, BaseException):
            self.incoming.put_nowait(payload)
        else:
            self.incoming.put_nowait(json.dumps(payload))


class FakeResolver:
    def __init__(self):
        self.profile = ResolvedInteractiveTTSProfile(
            safe=SafeVoiceProfile(
                id=PROFILE_ID,
                display_name="Fake interactive voice",
                locale="en-US",
                voice_display_name="Fake Voice",
            ),
            provider_id="fake",
            secret_ref="env:FAKE_KEY",
            settings=DeepgramFluxTTSSettings(model="flux-fake-en"),
        )

    def list_safe_profiles(self, user_id):
        return [self.profile.safe]

    def resolve(self, user_id, profile_id):
        if profile_id not in {None, PROFILE_ID}:
            raise VoiceError("profile_not_found", scope="session", retryable=False)
        return self.profile


class BaseFakeSession:
    def __init__(self):
        self.close_calls = 0
        self.closed = asyncio.Event()

    async def close(self):
        self.close_calls += 1
        self.closed.set()


class StreamingSession(BaseFakeSession):
    def __init__(self):
        super().__init__()
        self.received_text: list[str] = []

    def stream_utterance(self, request, text_chunks, cancellation):
        async def stream():
            async for text in text_chunks:
                self.received_text.append(text)
                yield PCM_FRAME

        return stream()


class StrongCancelSession(StreamingSession):
    """Stops at the queue boundary without emitting cancellation-late bytes."""


class WeakCancelSession(BaseFakeSession):
    def stream_utterance(self, request, text_chunks, cancellation):
        async def stream():
            async for _text in text_chunks:
                yield PCM_FRAME
                break
            await cancellation.event.wait()
            for _ in range(3):
                yield PCM_FRAME

        return stream()


class ImmediateFailureSession(BaseFakeSession):
    def stream_utterance(self, request, text_chunks, cancellation):
        async def stream():
            raise ProviderUnavailableError("secret upstream diagnostics")
            if False:
                yield b""

        return stream()


class EmptyOutputSession(BaseFakeSession):
    def stream_utterance(self, request, text_chunks, cancellation):
        async def stream():
            async for _text in text_chunks:
                pass
            if False:
                yield b""

        return stream()


class BlockingSession(BaseFakeSession):
    def stream_utterance(self, request, text_chunks, cancellation):
        async def stream():
            await self.closed.wait()
            if False:
                yield b""

        return stream()


class RecordingTelemetry:
    def __init__(self):
        self.records: list[tuple[str, dict[str, object]]] = []

    def record(self, event, attributes):
        self.records.append((event, attributes))


class FakeAdapter:
    provider_id = "fake"

    def __init__(self, session):
        self.session = session
        self.open_calls = 0

    async def open(self, settings, metadata):
        self.open_calls += 1
        return self.session


def create_module(session, *, telemetry=None, **limit_overrides):
    limits = InteractiveTTSLimits(
        interruption_grace_seconds=limit_overrides.pop(
            "interruption_grace_seconds", 0.03
        ),
        provider_close_timeout_seconds=limit_overrides.pop(
            "provider_close_timeout_seconds", 0.05
        ),
        force_cancel_wait_seconds=limit_overrides.pop(
            "force_cancel_wait_seconds", 0.02
        ),
        provider_finalization_timeout_seconds=limit_overrides.pop(
            "provider_finalization_timeout_seconds", 0.1
        ),
        session_idle_timeout_seconds=limit_overrides.pop(
            "session_idle_timeout_seconds", 1
        ),
        **limit_overrides,
    )
    adapter = FakeAdapter(session)
    module = InteractiveSpeechSynthesisModule(
        registry=InteractiveTTSRegistry({"fake": adapter}),
        profile_resolver=FakeResolver(),
        limits=limits,
        telemetry=telemetry,
    )
    return module, adapter


async def wait_for_frame(connection, predicate, *, timeout=1.0):
    async def wait():
        while True:
            for index, frame in enumerate(connection.frames):
                if predicate(frame):
                    return index, frame
            await asyncio.sleep(0.001)

    return await asyncio.wait_for(wait(), timeout=timeout)


async def wait_for_json(connection, message_type, *, utterance_id=None, timeout=1.0):
    return await wait_for_frame(
        connection,
        lambda frame: frame[0] == "json"
        and frame[1].get("type") == message_type
        and (utterance_id is None or frame[1].get("utterance_id") == utterance_id),
        timeout=timeout,
    )


async def start_session(module, connection):
    task = asyncio.create_task(module.run(connection, user_id="user-1"))
    connection.push(
        {
            "type": "session.start",
            "protocol_version": 1,
            "profile_id": PROFILE_ID,
        }
    )
    await wait_for_json(connection, "session.ready")
    return task


async def close_session(connection, task):
    connection.push({"type": "session.close"})
    await wait_for_json(connection, "session.closed")
    await asyncio.wait_for(task, timeout=1)


@pytest.mark.asyncio
async def test_audio_can_arrive_before_text_end_and_terminal_is_exactly_once():
    provider_session = StreamingSession()
    module, adapter = create_module(provider_session)
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push(
        {
            "type": "utterance.start",
            "utterance_id": utterance_id,
            "locale": "en-US",
        }
    )
    await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
    connection.push(
        {
            "type": "text.append",
            "utterance_id": utterance_id,
            "text": "Hello before the input ends.",
        }
    )
    binary_index, _ = await wait_for_frame(
        connection,
        lambda frame: frame[0] == "binary",
    )
    assert not any(
        kind == "json" and payload.get("type") == "utterance.done"
        for kind, payload in connection.frames
    )

    connection.push({"type": "text.end", "utterance_id": utterance_id})
    done_index, (_, done) = await wait_for_json(
        connection,
        "utterance.done",
        utterance_id=utterance_id,
    )
    assert binary_index < done_index
    assert done["status"] == "completed"

    connection.push({"type": "text.end", "utterance_id": utterance_id})
    await asyncio.sleep(0.01)
    assert (
        sum(
            kind == "json"
            and payload.get("type") == "utterance.done"
            and payload.get("utterance_id") == utterance_id
            for kind, payload in connection.frames
        )
        == 1
    )
    assert provider_session.received_text == ["Hello before the input ends."]
    assert adapter.open_calls == 1
    assert connection.concurrent_send_detected is False

    await close_session(connection, task)
    assert provider_session.close_calls == 1


@pytest.mark.asyncio
async def test_two_sequential_utterances_reuse_one_logical_provider_session():
    provider_session = StreamingSession()
    telemetry = RecordingTelemetry()
    module, adapter = create_module(provider_session, telemetry=telemetry)
    connection = FakeConnection()
    task = await start_session(module, connection)

    for expected_binary_count, text in enumerate(("First", "Second"), start=1):
        utterance_id = str(uuid.uuid4())
        connection.push({"type": "utterance.start", "utterance_id": utterance_id})
        await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
        connection.push(
            {"type": "text.append", "utterance_id": utterance_id, "text": text}
        )
        await wait_for_frame(
            connection,
            lambda frame: frame[0] == "binary"
            and sum(kind == "binary" for kind, _payload in connection.frames)
            >= expected_binary_count,
        )
        connection.push({"type": "text.end", "utterance_id": utterance_id})
        _, (_, done) = await wait_for_json(
            connection,
            "utterance.done",
            utterance_id=utterance_id,
        )
        assert done["status"] == "completed"

    assert adapter.open_calls == 1
    assert provider_session.received_text == ["First", "Second"]
    ready_records = [
        attributes
        for event, attributes in telemetry.records
        if event == "provider_ready"
    ]
    assert [record["session_temperature"] for record in ready_records] == [
        "cold",
        "warm",
    ]
    required_events = {
        "utterance.accepted",
        "provider_open_or_lease_started",
        "provider_ready",
        "first_non_whitespace_text_received",
        "first_text_sent_upstream",
        "text.end_received",
        "first_provider_audio_received",
        "first_canonical_audio_produced",
        "first_audio_forwarded_to_client",
        "provider_terminal_received",
        "provider_cleanup_completed",
        "utterance_terminal_emitted",
    }
    assert required_events <= {event for event, _attributes in telemetry.records}
    assert "secret" not in repr(telemetry.records).lower()
    await close_session(connection, task)


@pytest.mark.asyncio
async def test_strong_cancel_provider_reaches_one_interrupted_terminal_cleanly():
    provider_session = StrongCancelSession()
    module, _adapter = create_module(provider_session)
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": utterance_id})
    await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
    connection.push(
        {"type": "text.append", "utterance_id": utterance_id, "text": "Hello"}
    )
    await wait_for_frame(connection, lambda frame: frame[0] == "binary")
    connection.push({"type": "utterance.interrupt", "utterance_id": utterance_id})

    _, (_, done) = await wait_for_json(
        connection,
        "utterance.done",
        utterance_id=utterance_id,
    )
    assert done["status"] == "interrupted"
    assert provider_session.close_calls == 0

    await close_session(connection, task)


@pytest.mark.asyncio
async def test_weak_cancel_provider_audio_is_suppressed_after_interrupt():
    telemetry = RecordingTelemetry()
    module, _adapter = create_module(WeakCancelSession(), telemetry=telemetry)
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": utterance_id})
    await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
    connection.push(
        {"type": "text.append", "utterance_id": utterance_id, "text": "Hello"}
    )
    await wait_for_frame(connection, lambda frame: frame[0] == "binary")
    connection.push(
        {
            "type": "utterance.interrupt",
            "utterance_id": utterance_id,
            "reason": "user_spoke",
        }
    )

    done_index, (_, done) = await wait_for_json(
        connection,
        "utterance.done",
        utterance_id=utterance_id,
    )
    assert done["status"] == "interrupted"
    assert sum(kind == "binary" for kind, _payload in connection.frames) == 1
    assert all(
        kind != "binary" for kind, _payload in connection.frames[done_index + 1 :]
    )
    telemetry_events = [event for event, _attributes in telemetry.records]
    assert (
        telemetry_events.index("interrupt_requested")
        < telemetry_events.index("last_audio_forwarded_after_interrupt")
        < telemetry_events.index("utterance_terminal_emitted")
    )

    await close_session(connection, task)


@pytest.mark.asyncio
async def test_second_active_utterance_is_rejected_instead_of_queued():
    module, _adapter = create_module(StreamingSession())
    connection = FakeConnection()
    task = await start_session(module, connection)
    first_id = str(uuid.uuid4())
    second_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": first_id})
    await wait_for_json(connection, "utterance.started", utterance_id=first_id)
    connection.push({"type": "utterance.start", "utterance_id": second_id})
    _, (_, error) = await wait_for_json(
        connection,
        "error",
        utterance_id=second_id,
    )

    assert error["code"] == "utterance_busy"
    assert not any(
        kind == "json"
        and payload.get("type") == "utterance.started"
        and payload.get("utterance_id") == second_id
        for kind, payload in connection.frames
    )

    connection.push({"type": "utterance.interrupt", "utterance_id": first_id})
    await wait_for_json(connection, "utterance.done", utterance_id=first_id)
    await close_session(connection, task)


@pytest.mark.asyncio
async def test_provider_failure_is_sanitized_and_followed_by_failed_terminal():
    module, _adapter = create_module(ImmediateFailureSession())
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": utterance_id})
    _, (_, error) = await wait_for_json(
        connection,
        "error",
        utterance_id=utterance_id,
    )
    _, (_, done) = await wait_for_json(
        connection,
        "utterance.done",
        utterance_id=utterance_id,
    )

    assert error == {
        "type": "error",
        "code": "provider_unavailable",
        "message": "The speech provider is temporarily unavailable.",
        "scope": "utterance",
        "retryable": True,
        "utterance_id": utterance_id,
    }
    assert "secret upstream diagnostics" not in json.dumps(connection.frames)
    assert done["status"] == "failed"

    await close_session(connection, task)


@pytest.mark.asyncio
async def test_provider_completion_without_audio_fails_closed():
    module, _adapter = create_module(EmptyOutputSession())
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": utterance_id})
    await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
    connection.push(
        {"type": "text.append", "utterance_id": utterance_id, "text": "Hello"}
    )
    connection.push({"type": "text.end", "utterance_id": utterance_id})

    _, (_, error) = await wait_for_json(
        connection,
        "error",
        utterance_id=utterance_id,
    )
    _, (_, done) = await wait_for_json(
        connection,
        "utterance.done",
        utterance_id=utterance_id,
    )
    assert error["code"] == "provider_output_invalid"
    assert done["status"] == "failed"
    await close_session(connection, task)


@pytest.mark.asyncio
async def test_finalization_timeout_forces_close_and_failed_terminal():
    provider_session = BlockingSession()
    module, adapter = create_module(
        provider_session,
        provider_finalization_timeout_seconds=0.02,
        interruption_grace_seconds=0.01,
    )
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": utterance_id})
    await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
    connection.push({"type": "text.end", "utterance_id": utterance_id})

    _, (_, error) = await wait_for_json(
        connection,
        "error",
        utterance_id=utterance_id,
    )
    _, (_, done) = await wait_for_json(
        connection,
        "utterance.done",
        utterance_id=utterance_id,
    )
    assert error["code"] == "provider_timeout"
    assert done["status"] == "failed"
    assert provider_session.close_calls == 1
    assert adapter.open_calls == 1

    await close_session(connection, task)


@pytest.mark.asyncio
async def test_bounded_text_queue_fails_the_utterance_when_full():
    provider_session = BlockingSession()
    module, _adapter = create_module(
        provider_session,
        text_queue_max_items=1,
        text_queue_max_bytes=100,
        interruption_grace_seconds=0.01,
    )
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": utterance_id})
    await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
    connection.push(
        {"type": "text.append", "utterance_id": utterance_id, "text": "first"}
    )
    connection.push(
        {"type": "text.append", "utterance_id": utterance_id, "text": "second"}
    )

    _, (_, error) = await wait_for_json(
        connection,
        "error",
        utterance_id=utterance_id,
    )
    _, (_, done) = await wait_for_json(
        connection,
        "utterance.done",
        utterance_id=utterance_id,
    )
    assert error["code"] == "input_queue_full"
    assert done["status"] == "failed"

    await close_session(connection, task)


@pytest.mark.asyncio
async def test_client_disconnect_closes_provider_and_cancels_active_work():
    provider_session = StreamingSession()
    module, _adapter = create_module(provider_session)
    connection = FakeConnection()
    task = await start_session(module, connection)
    utterance_id = str(uuid.uuid4())

    connection.push({"type": "utterance.start", "utterance_id": utterance_id})
    await wait_for_json(connection, "utterance.started", utterance_id=utterance_id)
    connection.push(ClientDisconnected())
    await asyncio.wait_for(task, timeout=1)

    assert provider_session.close_calls == 1
    assert connection.close_calls
