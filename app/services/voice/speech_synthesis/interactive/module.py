"""Provider-neutral interactive speech-synthesis session orchestration."""

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import suppress
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Literal, Protocol

from app.services.voice.shared.audio import (
    CANONICAL_PCM_FORMAT,
    InvalidPCM16ChunkError,
    PCM16ChunkNormalizer,
)
from app.services.voice.shared.errors import ProviderTimeoutError, VoiceError
from app.services.voice.shared.ids import new_session_id, new_trace_id, new_utterance_id
from app.services.voice.shared.runtime import (
    GenerationGate,
    QueueLimitExceeded,
    SerializedWebSocketWriter,
)
from app.services.voice.shared.telemetry import (
    NullVoiceTelemetrySink,
    VoiceTelemetrySink,
    VoiceTimeline,
)

from .models import (
    CancellationSignal,
    InteractiveTTSAdapter,
    InteractiveTTSProfileResolver,
    InteractiveTTSProviderSession,
    InteractiveTTSUtterance,
    ProviderSessionMetadata,
    ResolvedInteractiveTTSProfile,
)
from .protocol import (
    InteractiveTTSClientMessage,
    ProtocolViolation,
    SessionCloseMessage,
    SessionStartMessage,
    TextAppendMessage,
    TextEndMessage,
    UtteranceInterruptMessage,
    UtteranceStartMessage,
    parse_client_message,
    session_closed_message,
    session_ready_message,
    utterance_done_message,
    utterance_started_message,
)
from .registry import InteractiveTTSRegistry
from .text_queue import InteractiveTextQueue

logger = logging.getLogger(__name__)


class InteractiveTTSConnection(Protocol):
    async def receive_text(self) -> str: ...

    async def send_json(self, payload: dict[str, object]) -> None: ...

    async def send_bytes(self, payload: bytes) -> None: ...

    async def close(self, code: int = 1000, reason: str = "") -> None: ...


@dataclass(frozen=True)
class InteractiveTTSLimits:
    max_control_frame_bytes: int = 32 * 1024
    max_text_chunk_bytes: int = 4 * 1024
    max_utterance_bytes: int = 20 * 1024
    text_queue_max_items: int = 64
    text_queue_max_bytes: int = 16 * 1024
    audio_frame_target_bytes: int = 1_920
    audio_frame_max_bytes: int = 32 * 1024
    writer_send_timeout_seconds: float = 5.0
    provider_open_timeout_seconds: float = 10.0
    provider_finalization_timeout_seconds: float = 30.0
    interruption_grace_seconds: float = 0.75
    provider_close_timeout_seconds: float = 2.0
    force_cancel_wait_seconds: float = 0.25
    session_idle_timeout_seconds: float = 120.0

    def __post_init__(self) -> None:
        integer_limits = (
            self.max_control_frame_bytes,
            self.max_text_chunk_bytes,
            self.max_utterance_bytes,
            self.text_queue_max_items,
            self.text_queue_max_bytes,
            self.audio_frame_target_bytes,
            self.audio_frame_max_bytes,
        )
        timeout_limits = (
            self.writer_send_timeout_seconds,
            self.provider_open_timeout_seconds,
            self.provider_finalization_timeout_seconds,
            self.interruption_grace_seconds,
            self.provider_close_timeout_seconds,
            self.force_cancel_wait_seconds,
            self.session_idle_timeout_seconds,
        )
        if any(limit <= 0 for limit in integer_limits + timeout_limits):
            raise ValueError("Interactive TTS limits must be positive")
        if self.max_text_chunk_bytes > self.max_control_frame_bytes:
            raise ValueError("Text chunks cannot exceed the control-frame limit")
        if self.audio_frame_target_bytes > self.audio_frame_max_bytes:
            raise ValueError("Audio frame target cannot exceed its maximum")
        if self.audio_frame_target_bytes % 2 or self.audio_frame_max_bytes % 2:
            raise ValueError("PCM16 audio frame limits must be sample-aligned")


class ClientSessionState(StrEnum):
    STARTING = "starting"
    READY = "ready"
    ACCEPTING_TEXT = "accepting_text"
    FINALIZING = "finalizing"
    INTERRUPTING = "interrupting"
    CLOSING = "closing"
    CLOSED = "closed"


@dataclass
class _ActiveUtterance:
    client_utterance_id: str
    internal_utterance_id: str
    trace_id: str
    locale: str | None
    generation: int
    queue: InteractiveTextQueue
    cancellation: CancellationSignal
    timeline: VoiceTimeline
    total_text_bytes: int = 0
    text_ended: bool = False
    terminal_emitted: bool = False
    forced_error: VoiceError | None = None
    task: asyncio.Task[None] | None = None
    finalization_watchdog: asyncio.Task[None] | None = None
    done_event: asyncio.Event = field(default_factory=asyncio.Event)
    terminal_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    first_text_seen: bool = False
    first_text_sent: bool = False
    first_audio_seen: bool = False
    first_canonical_audio_seen: bool = False
    first_audio_forwarded: bool = False
    provider_cleanup_marked: bool = False


class InteractiveSpeechSynthesisModule:
    """Run one isolated logical session per authenticated client connection."""

    def __init__(
        self,
        *,
        registry: InteractiveTTSRegistry,
        profile_resolver: InteractiveTTSProfileResolver,
        limits: InteractiveTTSLimits | None = None,
        telemetry: VoiceTelemetrySink | None = None,
    ) -> None:
        self._registry = registry
        self._profile_resolver = profile_resolver
        self._limits = limits or InteractiveTTSLimits()
        self._telemetry = telemetry or NullVoiceTelemetrySink()

    async def run(self, connection: InteractiveTTSConnection, *, user_id: str) -> None:
        session = _InteractiveClientSession(
            connection=connection,
            user_id=user_id,
            registry=self._registry,
            profile_resolver=self._profile_resolver,
            limits=self._limits,
            telemetry=self._telemetry,
        )
        await session.run()


class _InteractiveClientSession:
    def __init__(
        self,
        *,
        connection: InteractiveTTSConnection,
        user_id: str,
        registry: InteractiveTTSRegistry,
        profile_resolver: InteractiveTTSProfileResolver,
        limits: InteractiveTTSLimits,
        telemetry: VoiceTelemetrySink,
    ) -> None:
        self.connection = connection
        self.user_id = user_id
        self.registry = registry
        self.profile_resolver = profile_resolver
        self.limits = limits
        self.telemetry = telemetry
        self.session_id = new_session_id()
        self.session_trace_id = new_trace_id()
        self.state = ClientSessionState.STARTING
        self.writer = SerializedWebSocketWriter(
            connection,
            send_timeout_seconds=limits.writer_send_timeout_seconds,
            max_binary_frame_bytes=limits.audio_frame_max_bytes,
        )
        self.gate = GenerationGate()
        self.profile: ResolvedInteractiveTTSProfile | None = None
        self.adapter: InteractiveTTSAdapter | None = None
        self.provider_session: InteractiveTTSProviderSession | None = None
        self.provider_close_lock = asyncio.Lock()
        self.active: _ActiveUtterance | None = None
        self.last_utterance_id: str | None = None
        self.seen_utterance_ids: set[str] = set()
        self.started_utterance_count = 0
        self.closing = False
        self.gracefully_closed = False

    async def run(self) -> None:
        close_code = 1000
        close_reason = ""
        try:
            await self._start_session()
            await self._message_loop()
            return
        except asyncio.CancelledError:
            close_code = 1012
            close_reason = "Session cancelled"
            raise
        except VoiceError as exc:
            close_code = 1002
            close_reason = exc.safe_message
            await self._try_send_error(exc)
        except Exception as exc:
            if not self._is_disconnect(exc):
                logger.warning(
                    "Interactive TTS session ended unexpectedly: session_id=%s error_type=%s",
                    self.session_id,
                    type(exc).__name__,
                )
                close_code = 1011
                close_reason = "Interactive speech synthesis failed"
                await self._try_send_error(
                    VoiceError("internal_error", scope="session", retryable=False)
                )
        finally:
            await self._cleanup()
            if not self.gracefully_closed:
                with suppress(Exception):
                    await self.connection.close(code=close_code, reason=close_reason)

    async def _start_session(self) -> None:
        raw = await self._receive_with_idle_timeout()
        message = self._parse(raw)
        if not isinstance(message, SessionStartMessage):
            raise VoiceError(
                "invalid_state",
                scope="session",
                retryable=False,
                internal_message="First control message must be session.start",
            )

        try:
            self.profile = self.profile_resolver.resolve(
                self.user_id,
                message.profile_id,
            )
        except VoiceError:
            raise
        except Exception as exc:
            raise VoiceError(
                "profile_not_found",
                scope="session",
                retryable=False,
                internal_message="Interactive TTS profile resolution failed",
            ) from exc

        self.adapter = self.registry.get(self.profile.provider_id)
        self.state = ClientSessionState.READY
        await self.writer.send_json(
            session_ready_message(
                session_id=self.session_id,
                profile_id=self.profile.safe.id,
                audio=CANONICAL_PCM_FORMAT,
            )
        )

    async def _message_loop(self) -> None:
        while not self.closing:
            raw = await self._receive_with_idle_timeout()
            try:
                message = self._parse(raw)
            except ProtocolViolation as exc:
                await self._handle_protocol_violation(exc)
                continue
            should_close = await self._dispatch(message)
            if should_close:
                return

    async def _dispatch(self, message: InteractiveTTSClientMessage) -> bool:
        if isinstance(message, SessionStartMessage):
            await self._send_error(
                VoiceError("invalid_state", scope="session", retryable=False)
            )
            return False
        if isinstance(message, SessionCloseMessage):
            await self._graceful_close()
            return True
        if isinstance(message, UtteranceStartMessage):
            await self._start_utterance(message)
            return False
        if isinstance(message, TextAppendMessage):
            await self._append_text(message)
            return False
        if isinstance(message, TextEndMessage):
            await self._end_text(message)
            return False
        if isinstance(message, UtteranceInterruptMessage):
            await self._interrupt_message(message)
            return False
        raise AssertionError("Unhandled interactive TTS control message")

    async def _start_utterance(self, message: UtteranceStartMessage) -> None:
        if self.active is not None:
            await self._send_error(
                VoiceError("utterance_busy", scope="utterance", retryable=False),
                utterance_id=message.utterance_id,
            )
            return
        if message.utterance_id in self.seen_utterance_ids:
            await self._send_error(
                VoiceError("invalid_state", scope="utterance", retryable=False),
                utterance_id=message.utterance_id,
            )
            return
        if self.profile is None:
            raise VoiceError("internal_error", scope="session", retryable=False)

        generation = self.gate.open()
        trace_id = new_trace_id()
        session_temperature = "cold" if self.started_utterance_count == 0 else "warm"
        self.started_utterance_count += 1
        active = _ActiveUtterance(
            client_utterance_id=message.utterance_id,
            internal_utterance_id=new_utterance_id(),
            trace_id=trace_id,
            locale=message.locale,
            generation=generation,
            queue=InteractiveTextQueue(
                max_items=self.limits.text_queue_max_items,
                max_bytes=self.limits.text_queue_max_bytes,
            ),
            cancellation=CancellationSignal.create(),
            timeline=VoiceTimeline(
                sink=self.telemetry,
                session_id=self.session_id,
                trace_id=trace_id,
                provider_id=self.profile.provider_id,
                profile_id=self.profile.safe.id,
                utterance_id=message.utterance_id,
                dimensions={"session_temperature": session_temperature},
            ),
        )
        self.active = active
        self.seen_utterance_ids.add(message.utterance_id)
        self.state = ClientSessionState.ACCEPTING_TEXT
        active.timeline.mark("utterance.accepted")
        await self.writer.send_json(utterance_started_message(message.utterance_id))
        active.task = asyncio.create_task(
            self._run_utterance(active),
            name=f"interactive-tts-{active.internal_utterance_id}",
        )
        active.task.add_done_callback(self._consume_task_result)

    async def _append_text(self, message: TextAppendMessage) -> None:
        active = self._matching_active(message.utterance_id)
        if active is None or self.state != ClientSessionState.ACCEPTING_TEXT:
            await self._send_error(
                VoiceError("invalid_state", scope="utterance", retryable=False),
                utterance_id=message.utterance_id,
            )
            return

        chunk_bytes = len(message.text.encode("utf-8"))
        if active.total_text_bytes + chunk_bytes > self.limits.max_utterance_bytes:
            await self._stop_active(
                active,
                error=VoiceError(
                    "utterance_too_large",
                    scope="utterance",
                    retryable=False,
                ),
                reason="utterance_too_large",
            )
            return

        try:
            await active.queue.append(message.text)
        except QueueLimitExceeded:
            await self._stop_active(
                active,
                error=VoiceError(
                    "input_queue_full",
                    scope="utterance",
                    retryable=False,
                ),
                reason="input_queue_full",
            )
            return

        active.total_text_bytes += chunk_bytes
        if not active.first_text_seen:
            active.first_text_seen = True
            active.timeline.mark("first_non_whitespace_text_received")

    async def _end_text(self, message: TextEndMessage) -> None:
        active = self._matching_active(message.utterance_id)
        if active is None:
            if message.utterance_id == self.last_utterance_id:
                return
            await self._send_error(
                VoiceError("invalid_state", scope="utterance", retryable=False),
                utterance_id=message.utterance_id,
            )
            return
        if active.text_ended or self.state == ClientSessionState.INTERRUPTING:
            return

        active.text_ended = True
        self.state = ClientSessionState.FINALIZING
        active.timeline.mark("text.end_received")
        await active.queue.end()
        if not active.terminal_emitted:
            active.finalization_watchdog = asyncio.create_task(
                self._watch_finalization(active),
                name=f"interactive-tts-finalize-{active.internal_utterance_id}",
            )

    async def _interrupt_message(self, message: UtteranceInterruptMessage) -> None:
        active = self._matching_active(message.utterance_id)
        if active is None:
            if message.utterance_id == self.last_utterance_id:
                return
            await self._send_error(
                VoiceError("invalid_state", scope="utterance", retryable=False),
                utterance_id=message.utterance_id,
            )
            return
        if self.state == ClientSessionState.INTERRUPTING:
            return
        await self._stop_active(
            active,
            error=None,
            reason=message.reason or "client_interrupt",
        )

    async def _run_utterance(self, active: _ActiveUtterance) -> None:
        status: Literal["completed", "interrupted", "failed"] = "completed"
        error: VoiceError | None = None
        pending = bytearray()
        normalizer = PCM16ChunkNormalizer()

        try:
            provider_session_reused = self.provider_session is not None
            active.timeline.mark(
                "provider_open_or_lease_started",
                provider_session_reused=provider_session_reused,
            )
            provider_session = await self._ensure_provider_session()
            active.timeline.mark(
                "provider_ready",
                provider_session_reused=provider_session_reused,
            )
            request = InteractiveTTSUtterance(
                internal_utterance_id=active.internal_utterance_id,
                trace_id=active.trace_id,
                locale=active.locale,
            )
            stream = provider_session.stream_utterance(
                request,
                self._metered_text_chunks(active),
                active.cancellation,
            )
            async for provider_chunk in stream:
                if not active.first_audio_seen:
                    active.first_audio_seen = True
                    active.timeline.mark("first_provider_audio_received")
                if active.cancellation.is_cancelled:
                    active.timeline.mark("late_provider_audio_suppressed")
                    continue
                aligned = normalizer.feed(provider_chunk)
                if aligned:
                    if not active.first_canonical_audio_seen:
                        active.first_canonical_audio_seen = True
                        active.timeline.mark("first_canonical_audio_produced")
                    pending.extend(aligned)
                while len(pending) >= self.limits.audio_frame_target_bytes:
                    frame_size = min(
                        len(pending),
                        self.limits.audio_frame_max_bytes,
                    )
                    frame_size -= frame_size % 2
                    frame = bytes(pending[:frame_size])
                    del pending[:frame_size]
                    forwarded = await self.writer.send_audio(
                        frame,
                        gate=self.gate,
                        generation=active.generation,
                    )
                    if forwarded and not active.first_audio_forwarded:
                        active.first_audio_forwarded = True
                        active.timeline.mark("first_audio_forwarded_to_client")

            normalizer.finish()
            if active.forced_error is not None:
                error = active.forced_error
                status = "failed"
            elif active.cancellation.is_cancelled:
                status = "interrupted"
            elif not active.text_ended:
                error = VoiceError(
                    "provider_protocol_error",
                    scope="utterance",
                    retryable=False,
                    internal_message="Provider completed before logical text end",
                )
                status = "failed"
            elif not active.first_audio_seen:
                error = VoiceError(
                    "provider_output_invalid",
                    scope="utterance",
                    retryable=False,
                    internal_message="Provider completed without audio",
                )
                status = "failed"
            else:
                if pending:
                    forwarded = await self.writer.send_audio(
                        bytes(pending),
                        gate=self.gate,
                        generation=active.generation,
                    )
                    if forwarded and not active.first_audio_forwarded:
                        active.first_audio_forwarded = True
                        active.timeline.mark("first_audio_forwarded_to_client")
                active.timeline.mark("provider_terminal_received")
        except asyncio.CancelledError:
            if active.forced_error is not None:
                error = active.forced_error
                status = "failed"
            else:
                status = "interrupted"
        except InvalidPCM16ChunkError as exc:
            error = VoiceError(
                "provider_output_invalid",
                scope="utterance",
                retryable=False,
                internal_message=str(exc),
            )
            status = "failed"
        except VoiceError as exc:
            error = exc
            status = "failed"
        except Exception as exc:
            logger.warning(
                "Interactive TTS provider task failed: session_id=%s provider_id=%s error_type=%s",
                self.session_id,
                self.profile.provider_id if self.profile else "unknown",
                type(exc).__name__,
            )
            error = VoiceError(
                "internal_error",
                scope="utterance",
                retryable=False,
                internal_message="Unhandled interactive provider failure",
            )
            status = "failed"

        if status == "failed":
            await self._close_provider_session()
        self._mark_provider_cleanup(active, status=status)
        await self._emit_terminal(active, status=status, error=error)

    async def _metered_text_chunks(
        self,
        active: _ActiveUtterance,
    ) -> AsyncIterator[str]:
        async for chunk in active.queue.chunks():
            if not active.first_text_sent:
                active.first_text_sent = True
                active.timeline.mark("first_text_sent_upstream")
            yield chunk

    @staticmethod
    def _mark_provider_cleanup(
        active: _ActiveUtterance,
        *,
        status: Literal["completed", "interrupted", "failed"],
    ) -> None:
        if active.provider_cleanup_marked:
            return
        active.provider_cleanup_marked = True
        active.timeline.mark("provider_cleanup_completed", status=status)

    async def _watch_finalization(self, active: _ActiveUtterance) -> None:
        try:
            await asyncio.sleep(self.limits.provider_finalization_timeout_seconds)
            if active.terminal_emitted or self.active is not active:
                return
            await self._stop_active(
                active,
                error=ProviderTimeoutError(
                    "Interactive provider finalization timed out"
                ),
                reason="provider_timeout",
            )
        except asyncio.CancelledError:
            return

    async def _stop_active(
        self,
        active: _ActiveUtterance,
        *,
        error: VoiceError | None,
        reason: str,
    ) -> None:
        if active.terminal_emitted:
            return
        if error is not None:
            active.forced_error = error
        self.state = ClientSessionState.INTERRUPTING
        active.timeline.mark("interrupt_requested", reason=reason)
        await self.writer.invalidate_generation(self.gate, active.generation)
        active.timeline.mark("last_audio_forwarded_after_interrupt")
        active.cancellation.cancel(reason)
        await active.queue.abort()

        task = active.task
        if task is not None and task is not asyncio.current_task():
            try:
                await asyncio.wait_for(
                    asyncio.shield(task),
                    timeout=self.limits.interruption_grace_seconds,
                )
            except TimeoutError:
                await self._close_provider_session()
                task.cancel()
                try:
                    await asyncio.wait_for(
                        asyncio.shield(task),
                        timeout=self.limits.force_cancel_wait_seconds,
                    )
                except (TimeoutError, asyncio.CancelledError):
                    task.add_done_callback(self._consume_task_result)

        if not active.terminal_emitted:
            terminal_status: Literal["interrupted", "failed"] = (
                "failed" if active.forced_error is not None else "interrupted"
            )
            await self._emit_terminal(
                active,
                status=terminal_status,
                error=active.forced_error,
            )

    async def _emit_terminal(
        self,
        active: _ActiveUtterance,
        *,
        status: Literal["completed", "interrupted", "failed"],
        error: VoiceError | None,
    ) -> None:
        async with active.terminal_lock:
            if active.terminal_emitted:
                return
            self._mark_provider_cleanup(active, status=status)
            active.terminal_emitted = True
            messages: list[dict[str, object]] = []
            if error is not None:
                messages.append(
                    error.as_protocol_dict(
                        utterance_id=active.client_utterance_id,
                    )
                )
            messages.append(utterance_done_message(active.client_utterance_id, status))
            try:
                await self.writer.finish_generation(
                    gate=self.gate,
                    generation=active.generation,
                    messages=messages,
                )
            finally:
                watchdog = active.finalization_watchdog
                if watchdog is not None and watchdog is not asyncio.current_task():
                    watchdog.cancel()
                active.timeline.mark("utterance_terminal_emitted", status=status)
                self.last_utterance_id = active.client_utterance_id
                if self.active is active:
                    self.active = None
                    if not self.closing:
                        self.state = ClientSessionState.READY
                active.done_event.set()

    async def _handle_protocol_violation(self, error: ProtocolViolation) -> None:
        active = self.active
        if (
            error.scope == "utterance"
            and active is not None
            and error.utterance_id == active.client_utterance_id
        ):
            await self._stop_active(
                active,
                error=error,
                reason=error.code,
            )
            return
        await self._send_error(error, utterance_id=error.utterance_id)

    async def _graceful_close(self) -> None:
        if self.gracefully_closed:
            return
        self.closing = True
        self.state = ClientSessionState.CLOSING
        active = self.active
        if active is not None and not active.terminal_emitted:
            await self._stop_active(active, error=None, reason="session_close")
        await self._close_provider_session()
        await self.writer.send_json(session_closed_message(self.session_id))
        await self.writer.close()
        self.state = ClientSessionState.CLOSED
        self.gracefully_closed = True
        with suppress(Exception):
            await self.connection.close(code=1000, reason="")

    async def _cleanup(self) -> None:
        if self.state == ClientSessionState.CLOSED:
            return
        self.closing = True
        self.state = ClientSessionState.CLOSING
        active = self.active
        if active is not None and not active.terminal_emitted:
            with suppress(Exception):
                await self.writer.invalidate_generation(self.gate, active.generation)
            active.cancellation.cancel("client_disconnect")
            with suppress(Exception):
                await active.queue.abort()
        await self._close_provider_session()
        if active is not None and active.task is not None and not active.task.done():
            active.task.cancel()
            try:
                await asyncio.wait_for(
                    asyncio.shield(active.task),
                    timeout=self.limits.force_cancel_wait_seconds,
                )
            except (TimeoutError, asyncio.CancelledError):
                active.task.add_done_callback(self._consume_task_result)
        with suppress(Exception):
            await self.writer.close()
        self.state = ClientSessionState.CLOSED

    async def _ensure_provider_session(self) -> InteractiveTTSProviderSession:
        if self.provider_session is not None:
            return self.provider_session
        if self.adapter is None or self.profile is None:
            raise VoiceError("internal_error", scope="session", retryable=False)

        metadata = ProviderSessionMetadata(
            session_id=self.session_id,
            trace_id=self.session_trace_id,
            user_id=self.user_id,
            profile_id=self.profile.safe.id,
            secret_ref=self.profile.secret_ref,
        )
        try:
            async with asyncio.timeout(self.limits.provider_open_timeout_seconds):
                from app.services.usage.live import open_metered_session

                provider_session = await open_metered_session(
                    "interactive_speech",
                    self.adapter,
                    self.profile.settings,
                    metadata,
                )
        except TimeoutError as exc:
            raise ProviderTimeoutError("Interactive provider open timed out") from exc
        self.provider_session = provider_session
        return provider_session

    async def _close_provider_session(self) -> None:
        async with self.provider_close_lock:
            provider_session = self.provider_session
            self.provider_session = None
            if provider_session is None:
                return
            try:
                async with asyncio.timeout(self.limits.provider_close_timeout_seconds):
                    await provider_session.close()
            except TimeoutError:
                logger.warning(
                    "Interactive TTS provider close timed out: session_id=%s provider_id=%s",
                    self.session_id,
                    self.profile.provider_id if self.profile else "unknown",
                )
            except Exception as exc:
                logger.warning(
                    "Interactive TTS provider close failed: session_id=%s provider_id=%s error_type=%s",
                    self.session_id,
                    self.profile.provider_id if self.profile else "unknown",
                    type(exc).__name__,
                )

    async def _send_error(
        self,
        error: VoiceError,
        *,
        utterance_id: str | None = None,
    ) -> None:
        await self.writer.send_json(error.as_protocol_dict(utterance_id=utterance_id))

    async def _try_send_error(self, error: VoiceError) -> None:
        with suppress(Exception):
            await self._send_error(error)

    async def _receive_with_idle_timeout(self) -> str:
        try:
            async with asyncio.timeout(self.limits.session_idle_timeout_seconds):
                return await self.connection.receive_text()
        except TimeoutError as exc:
            raise VoiceError(
                "invalid_state",
                scope="session",
                retryable=False,
                internal_message="Interactive TTS session was idle too long",
            ) from exc

    def _parse(self, raw: str) -> InteractiveTTSClientMessage:
        return parse_client_message(
            raw,
            max_control_frame_bytes=self.limits.max_control_frame_bytes,
            max_text_chunk_bytes=self.limits.max_text_chunk_bytes,
        )

    def _matching_active(self, utterance_id: str) -> _ActiveUtterance | None:
        active = self.active
        if active is None or active.client_utterance_id != utterance_id:
            return None
        return active

    @staticmethod
    def _consume_task_result(task: asyncio.Task[None]) -> None:
        with suppress(asyncio.CancelledError, Exception):
            task.result()

    @staticmethod
    def _is_disconnect(exc: Exception) -> bool:
        return type(exc).__name__ in {
            "WebSocketDisconnect",
            "ClientDisconnected",
            "ConnectionClosed",
            "ConnectionClosedError",
            "ConnectionClosedOK",
        }
