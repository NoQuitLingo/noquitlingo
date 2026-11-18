"""Provider-neutral orchestration for one full-duplex voice conversation."""

import asyncio
import logging
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Mapping, Protocol

from app.services.voice.shared.audio import (
    CANONICAL_PCM_FORMAT,
    CONVERSATION_INPUT_PCM_FORMAT,
    InvalidPCM16ChunkError,
    PCM16ChunkNormalizer,
)
from app.services.voice.shared.errors import ProviderTimeoutError, VoiceError
from app.services.voice.shared.ids import (
    new_conversation_response_id,
    new_conversation_session_id,
    new_conversation_transcript_id,
    new_conversation_turn_id,
    new_trace_id,
)
from app.services.voice.shared.profiles import ProviderSessionMetadata
from app.services.voice.shared.runtime import GenerationGate, SerializedWebSocketWriter

from .models import (
    ConversationAudioChunk,
    ConversationProfileResolver,
    ConversationProviderEvent,
    ConversationResponseStatus,
    ConversationResponseTerminal,
    ConversationRole,
    ConversationTranscriptDelta,
    RealtimeConversationAdapter,
    RealtimeConversationProviderSession,
    ResolvedConversationProfile,
)
from .protocol import (
    ConversationProtocolViolation,
    InputEndMessage,
    ResponseInterruptMessage,
    SessionCloseMessage,
    SessionStartMessage,
    input_ready_message,
    parse_client_message,
    response_done_message,
    response_started_message,
    session_closed_message,
    session_ready_message,
    transcript_delta_message,
    transcript_done_message,
)

logger = logging.getLogger(__name__)


class RealtimeConversationConnection(Protocol):
    async def receive(self) -> dict[str, object]: ...

    async def send_json(self, payload: dict[str, object]) -> None: ...

    async def send_bytes(self, payload: bytes) -> None: ...

    async def close(self, code: int = 1000, reason: str = "") -> None: ...


@dataclass(frozen=True)
class RealtimeConversationLimits:
    max_control_frame_bytes: int = 32 * 1024
    max_system_instruction_bytes: int = 8 * 1024
    max_input_audio_frame_bytes: int = 32 * 1024
    max_output_audio_frame_bytes: int = 32 * 1024
    writer_send_timeout_seconds: float = 5.0
    provider_open_timeout_seconds: float = 10.0
    provider_operation_timeout_seconds: float = 5.0
    provider_reset_timeout_seconds: float = 2.0
    provider_close_timeout_seconds: float = 2.0
    force_cancel_wait_seconds: float = 0.25
    session_idle_timeout_seconds: float = 120.0

    def __post_init__(self) -> None:
        values = (
            self.max_control_frame_bytes,
            self.max_system_instruction_bytes,
            self.max_input_audio_frame_bytes,
            self.max_output_audio_frame_bytes,
            self.writer_send_timeout_seconds,
            self.provider_open_timeout_seconds,
            self.provider_operation_timeout_seconds,
            self.provider_reset_timeout_seconds,
            self.provider_close_timeout_seconds,
            self.force_cancel_wait_seconds,
            self.session_idle_timeout_seconds,
        )
        if any(value <= 0 for value in values):
            raise ValueError("Realtime conversation limits must be positive")
        if self.max_input_audio_frame_bytes % 2:
            raise ValueError("Conversation input frame limit must be PCM16 aligned")
        if self.max_output_audio_frame_bytes % 2:
            raise ValueError("Conversation output frame limit must be PCM16 aligned")


@dataclass
class _Transcript:
    transcript_id: str
    role: ConversationRole
    text: str = ""


@dataclass
class _ActiveResponse:
    response_id: str
    turn_id: str
    generation: int
    transcripts: dict[ConversationRole, _Transcript] = field(default_factory=dict)
    normalizer: PCM16ChunkNormalizer = field(default_factory=PCM16ChunkNormalizer)
    terminal_emitted: bool = False
    terminal_lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class _ClientDisconnected(Exception):
    pass


class _ConversationEnded(Exception):
    pass


class RealtimeConversationModule:
    """Run a stateful conversation behind a stable product protocol."""

    def __init__(
        self,
        *,
        adapters: Mapping[str, RealtimeConversationAdapter],
        profile_resolver: ConversationProfileResolver,
        limits: RealtimeConversationLimits | None = None,
    ) -> None:
        self._adapters = dict(adapters)
        self._profile_resolver = profile_resolver
        self._limits = limits or RealtimeConversationLimits()

    async def run(
        self,
        connection: RealtimeConversationConnection,
        *,
        user_id: str,
    ) -> None:
        session = _ConversationClientSession(
            connection=connection,
            user_id=user_id,
            adapters=self._adapters,
            profile_resolver=self._profile_resolver,
            limits=self._limits,
        )
        await session.run()


class _ConversationClientSession:
    def __init__(
        self,
        *,
        connection: RealtimeConversationConnection,
        user_id: str,
        adapters: Mapping[str, RealtimeConversationAdapter],
        profile_resolver: ConversationProfileResolver,
        limits: RealtimeConversationLimits,
    ) -> None:
        self.connection = connection
        self.user_id = user_id
        self.adapters = adapters
        self.profile_resolver = profile_resolver
        self.limits = limits
        self.session_id = new_conversation_session_id()
        self.trace_id = new_trace_id()
        self.writer = SerializedWebSocketWriter(
            connection,
            send_timeout_seconds=limits.writer_send_timeout_seconds,
            max_binary_frame_bytes=limits.max_output_audio_frame_bytes,
        )
        self.gate = GenerationGate()
        self.profile: ResolvedConversationProfile | None = None
        self.provider_session: RealtimeConversationProviderSession | None = None
        self.current_turn_id = new_conversation_turn_id()
        self.last_turn_id: str | None = None
        self.input_ended = False
        self.active_response: _ActiveResponse | None = None
        self.last_response_id: str | None = None
        self.suppress_provider_output = False
        self.reset_watchdog: asyncio.Task[None] | None = None
        self.abort_event = asyncio.Event()
        self.closing = False
        self.client_close_started = False
        self.gracefully_closed = False

    async def run(self) -> None:
        close_code = 1000
        close_reason = ""
        try:
            await self._start_session()
            await self._run_duplex()
        except _ClientDisconnected:
            pass
        except _ConversationEnded:
            close_code = 1011
            close_reason = "Conversation provider ended"
        except asyncio.CancelledError:
            close_code = 1012
            close_reason = "Conversation cancelled"
            raise
        except VoiceError as exc:
            close_code = 1002
            close_reason = exc.safe_message
            await self._try_send_error(exc)
        except Exception as exc:
            logger.warning(
                "Realtime conversation ended unexpectedly: session_id=%s error_type=%s",
                self.session_id,
                type(exc).__name__,
            )
            close_code = 1011
            close_reason = "Realtime conversation failed"
            await self._try_send_error(
                VoiceError("internal_error", scope="session", retryable=False)
            )
        finally:
            await self._cleanup()
            if not self.gracefully_closed:
                with suppress(Exception):
                    await self.connection.close(code=close_code, reason=close_reason)

    async def _start_session(self) -> None:
        frame = await self._receive_with_idle_timeout()
        raw = self._text_from_frame(frame)
        message = self._parse(raw)
        if not isinstance(message, SessionStartMessage):
            raise VoiceError(
                "invalid_state",
                scope="session",
                retryable=False,
                internal_message="First conversation message must be session.start",
            )

        try:
            self.profile = self.profile_resolver.resolve(
                self.user_id,
                message.profile_id,
                message.system_instruction,
            )
        except VoiceError:
            raise
        except Exception as exc:
            raise VoiceError(
                "profile_not_found",
                scope="session",
                retryable=False,
                internal_message="Conversation profile resolution failed",
            ) from exc

        adapter = self.adapters.get(self.profile.provider_id)
        if adapter is None:
            raise VoiceError(
                "provider_disabled",
                scope="session",
                retryable=False,
                internal_message="Resolved conversation provider is not registered",
            )
        metadata = ProviderSessionMetadata(
            session_id=self.session_id,
            trace_id=self.trace_id,
            user_id=self.user_id,
            profile_id=self.profile.id,
            secret_ref=self.profile.secret_ref,
        )
        try:
            async with asyncio.timeout(self.limits.provider_open_timeout_seconds):
                from app.services.usage.live import open_metered_session

                self.provider_session = await open_metered_session(
                    "realtime_conversation",
                    adapter,
                    self.profile.settings,
                    metadata,
                )
        except TimeoutError as exc:
            raise ProviderTimeoutError("Conversation provider open timed out") from exc

        await self.writer.send_json(
            session_ready_message(
                session_id=self.session_id,
                profile_id=self.profile.id,
                input_audio=CONVERSATION_INPUT_PCM_FORMAT,
                output_audio=CANONICAL_PCM_FORMAT,
            )
        )
        await self.writer.send_json(input_ready_message(self.current_turn_id))

    async def _run_duplex(self) -> None:
        provider = self._require_provider()
        client_task = asyncio.create_task(
            self._client_loop(), name=f"conversation-client-{self.session_id}"
        )
        provider_task = asyncio.create_task(
            self._provider_loop(provider),
            name=f"conversation-provider-{self.session_id}",
        )
        abort_task = asyncio.create_task(
            self.abort_event.wait(), name=f"conversation-abort-{self.session_id}"
        )
        tasks = {client_task, provider_task, abort_task}
        try:
            done, pending = await asyncio.wait(
                tasks,
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in done:
                task.result()
            if abort_task in done:
                raise _ConversationEnded
            if self.client_close_started:
                # Closing the provider ends its event stream before settlement
                # and session.closed finish. Let the client task complete both.
                await client_task
            if provider_task in done and not self.closing:
                raise VoiceError(
                    "provider_unavailable",
                    scope="session",
                    retryable=True,
                    internal_message="Conversation provider event stream ended",
                )
            self.closing = True
            await self._close_provider_session()
            await self._cancel_tasks(pending)
        finally:
            await self._cancel_tasks(tasks)

    async def _client_loop(self) -> None:
        while not self.closing:
            frame = await self._receive_with_idle_timeout()
            frame_type = frame.get("type")
            if frame_type == "websocket.disconnect":
                raise _ClientDisconnected
            binary = frame.get("bytes")
            if isinstance(binary, bytes):
                await self._handle_input_audio(binary)
                continue
            text = frame.get("text")
            if not isinstance(text, str):
                await self._send_error(
                    VoiceError("invalid_state", scope="session", retryable=False)
                )
                continue
            try:
                message = self._parse(text)
            except ConversationProtocolViolation as exc:
                await self._send_error(exc)
                continue

            if isinstance(message, SessionStartMessage):
                await self._send_error(
                    VoiceError("invalid_state", scope="session", retryable=False)
                )
            elif isinstance(message, InputEndMessage):
                await self._finish_input(message)
            elif isinstance(message, ResponseInterruptMessage):
                await self._interrupt_response(message)
            elif isinstance(message, SessionCloseMessage):
                await self._graceful_close()
                return
            else:
                raise AssertionError("Unhandled conversation control message")

    async def _handle_input_audio(self, audio: bytes) -> None:
        if not audio:
            return
        if len(audio) > self.limits.max_input_audio_frame_bytes or len(audio) % 2:
            await self._send_error(
                VoiceError(
                    "invalid_state",
                    scope="session",
                    retryable=False,
                    internal_message="Conversation input audio frame is invalid",
                )
            )
            return
        if self.suppress_provider_output:
            # A brief provider-reset window follows interruption. Dropping input
            # here avoids accidentally attaching microphone bytes to the stale turn.
            return
        if self.input_ended:
            await self._send_error(
                VoiceError("invalid_state", scope="session", retryable=False)
            )
            return
        provider = self._require_provider()
        try:
            async with asyncio.timeout(self.limits.provider_operation_timeout_seconds):
                await provider.send_audio(audio)
        except TimeoutError as exc:
            await self._fail_provider(
                ProviderTimeoutError("Conversation audio send timed out")
            )
            raise _ConversationEnded from exc
        except VoiceError as exc:
            await self._fail_provider(exc)
            raise _ConversationEnded from exc

    async def _finish_input(self, message: InputEndMessage) -> None:
        if message.turn_id == self.last_turn_id:
            return
        if message.turn_id != self.current_turn_id:
            await self._send_error(
                VoiceError("invalid_state", scope="session", retryable=False),
                turn_id=message.turn_id,
            )
            return
        if self.input_ended:
            return
        self.input_ended = True
        try:
            async with asyncio.timeout(self.limits.provider_operation_timeout_seconds):
                await self._require_provider().finish_input()
        except TimeoutError as exc:
            await self._fail_provider(
                ProviderTimeoutError("Conversation input finalization timed out")
            )
            raise _ConversationEnded from exc
        except VoiceError as exc:
            await self._fail_provider(exc)
            raise _ConversationEnded from exc

    async def _interrupt_response(self, message: ResponseInterruptMessage) -> None:
        if message.response_id == self.last_response_id:
            return
        active = self.active_response
        if active is None or message.response_id != active.response_id:
            await self._send_error(
                VoiceError("invalid_state", scope="session", retryable=False),
                response_id=message.response_id,
            )
            return

        self.suppress_provider_output = True
        await self.writer.invalidate_generation(self.gate, active.generation)
        try:
            async with asyncio.timeout(self.limits.provider_operation_timeout_seconds):
                await self._require_provider().interrupt(
                    played_output_ms=message.played_output_ms
                )
        except (TimeoutError, VoiceError) as exc:
            error = (
                ProviderTimeoutError("Conversation interruption timed out")
                if isinstance(exc, TimeoutError)
                else exc
            )
            self.closing = True
            await self._finish_response(
                active,
                status="failed",
                error=error,
                prepare_next_input=False,
            )
            raise _ConversationEnded from exc

        await self._finish_response(
            active,
            status="interrupted",
            prepare_next_input=False,
        )
        self._start_reset_watchdog()

    async def _provider_loop(
        self, provider: RealtimeConversationProviderSession
    ) -> None:
        try:
            async for event in provider.events():
                await self._handle_provider_event(event)
        except asyncio.CancelledError:
            raise
        except VoiceError as exc:
            if self.closing:
                return
            await self._fail_provider(exc)
            raise _ConversationEnded from exc
        except Exception as exc:
            if self.closing:
                return
            logger.warning(
                "Conversation adapter event loop failed: session_id=%s error_type=%s",
                self.session_id,
                type(exc).__name__,
            )
            await self._fail_provider(
                VoiceError(
                    "provider_protocol_error",
                    scope="session",
                    retryable=False,
                    internal_message="Unhandled conversation provider event failure",
                )
            )
            raise _ConversationEnded from exc

    async def _handle_provider_event(self, event: ConversationProviderEvent) -> None:
        from .models import ConversationUsage

        if isinstance(event, ConversationUsage):
            return  # Consumed by the hosted wrapper; harmless in self-hosted mode.
        if isinstance(event, ConversationResponseTerminal):
            if self.suppress_provider_output:
                self.suppress_provider_output = False
                self._cancel_reset_watchdog()
                await self._prepare_next_turn()
                return
            active = await self._ensure_response_started()
            await self._finish_response(active, status=event.status)
            return

        if self.suppress_provider_output:
            return
        if isinstance(event, ConversationAudioChunk):
            await self._forward_audio(event.pcm16_24khz_mono)
            return
        if isinstance(event, ConversationTranscriptDelta):
            await self._forward_transcript(event)
            return
        raise VoiceError(
            "provider_protocol_error",
            scope="session",
            retryable=False,
            internal_message="Unknown conversation provider event",
        )

    async def _forward_audio(self, audio: bytes) -> None:
        active = await self._ensure_response_started()
        try:
            aligned = active.normalizer.feed(audio)
        except (TypeError, ValueError) as exc:
            await self._fail_provider(
                VoiceError(
                    "provider_output_invalid",
                    scope="session",
                    retryable=False,
                    internal_message="Conversation provider returned invalid PCM",
                )
            )
            raise _ConversationEnded from exc
        for offset in range(0, len(aligned), self.limits.max_output_audio_frame_bytes):
            await self.writer.send_audio(
                aligned[offset : offset + self.limits.max_output_audio_frame_bytes],
                gate=self.gate,
                generation=active.generation,
            )

    async def _forward_transcript(self, event: ConversationTranscriptDelta) -> None:
        if not event.text:
            return
        active = self.active_response
        if event.role == "assistant":
            active = await self._ensure_response_started()
        transcript = self._get_transcript(event.role, active)
        transcript.text += event.text
        await self.writer.send_json(
            transcript_delta_message(
                transcript_id=transcript.transcript_id,
                turn_id=self.current_turn_id,
                response_id=active.response_id if active else None,
                role=event.role,
                text=event.text,
            )
        )

    def _get_transcript(
        self,
        role: ConversationRole,
        active: _ActiveResponse | None,
    ) -> _Transcript:
        if active is None:
            # A user transcript can precede the first assistant response event.
            active = _ActiveResponse(
                response_id="",
                turn_id=self.current_turn_id,
                generation=0,
            )
            self.active_response = active
        transcript = active.transcripts.get(role)
        if transcript is None:
            transcript = _Transcript(
                transcript_id=new_conversation_transcript_id(),
                role=role,
            )
            active.transcripts[role] = transcript
        return transcript

    async def _ensure_response_started(self) -> _ActiveResponse:
        active = self.active_response
        if active is not None and active.response_id:
            return active
        if active is None:
            active = _ActiveResponse(
                response_id="",
                turn_id=self.current_turn_id,
                generation=0,
            )
            self.active_response = active
        active.response_id = new_conversation_response_id()
        active.generation = self.gate.open()
        await self.writer.send_json(
            response_started_message(active.response_id, active.turn_id)
        )
        return active

    async def _finish_response(
        self,
        active: _ActiveResponse,
        *,
        status: ConversationResponseStatus,
        error: VoiceError | None = None,
        prepare_next_input: bool = True,
    ) -> None:
        async with active.terminal_lock:
            if active.terminal_emitted:
                return
            active.terminal_emitted = True
            try:
                active.normalizer.finish()
            except InvalidPCM16ChunkError:
                status = "failed"
                error = VoiceError(
                    "provider_output_invalid",
                    scope="session",
                    retryable=False,
                    internal_message="Conversation provider ended on a partial PCM sample",
                )

            transcript_status = "final" if status == "completed" else "discarded"
            messages: list[dict[str, object]] = []
            for role in ("user", "assistant"):
                transcript = active.transcripts.get(role)
                if transcript is not None:
                    messages.append(
                        transcript_done_message(
                            transcript_id=transcript.transcript_id,
                            turn_id=active.turn_id,
                            response_id=(
                                active.response_id if role == "assistant" else None
                            ),
                            role=role,
                            text=transcript.text,
                            status=transcript_status,
                        )
                    )
            if error is not None:
                messages.append(
                    self._error_payload(
                        error,
                        turn_id=active.turn_id,
                        response_id=active.response_id,
                    )
                )
            messages.append(
                response_done_message(
                    response_id=active.response_id,
                    turn_id=active.turn_id,
                    status=status,
                )
            )
            await self.writer.finish_generation(
                gate=self.gate,
                generation=active.generation,
                messages=messages,
            )
            self.last_response_id = active.response_id
            if self.active_response is active:
                self.active_response = None
            if prepare_next_input and not self.closing:
                await self._prepare_next_turn()

    async def _prepare_next_turn(self) -> None:
        if self.closing:
            return
        self.last_turn_id = self.current_turn_id
        self.current_turn_id = new_conversation_turn_id()
        self.input_ended = False
        await self.writer.send_json(input_ready_message(self.current_turn_id))

    async def _fail_provider(self, error: VoiceError) -> None:
        self.closing = True
        active = self.active_response
        if active is not None:
            if not active.response_id:
                active = await self._ensure_response_started()
            await self._finish_response(
                active,
                status="failed",
                error=error,
                prepare_next_input=False,
            )
        else:
            await self._send_error(error)

    async def _graceful_close(self) -> None:
        if self.gracefully_closed:
            return
        self.client_close_started = True
        self.closing = True
        self._cancel_reset_watchdog()
        active = self.active_response
        if active is not None:
            if not active.response_id:
                active = await self._ensure_response_started()
            await self._finish_response(
                active,
                status="cancelled",
                prepare_next_input=False,
            )
        await self._close_provider_session()
        await self.writer.send_json(session_closed_message(self.session_id))
        await self.writer.close()
        self.gracefully_closed = True
        with suppress(Exception):
            await self.connection.close(code=1000, reason="")

    def _start_reset_watchdog(self) -> None:
        self._cancel_reset_watchdog()
        self.reset_watchdog = asyncio.create_task(
            self._watch_provider_reset(),
            name=f"conversation-reset-{self.session_id}",
        )

    async def _watch_provider_reset(self) -> None:
        try:
            await asyncio.sleep(self.limits.provider_reset_timeout_seconds)
            if not self.suppress_provider_output or self.closing:
                return
            await self._send_error(
                ProviderTimeoutError("Conversation provider reset timed out")
            )
            self.closing = True
            await self._close_provider_session()
            self.abort_event.set()
        except asyncio.CancelledError:
            return

    def _cancel_reset_watchdog(self) -> None:
        task = self.reset_watchdog
        self.reset_watchdog = None
        if task is not None and task is not asyncio.current_task():
            task.cancel()

    async def _cancel_tasks(self, tasks: set[asyncio.Task[object]]) -> None:
        pending = {task for task in tasks if not task.done()}
        for task in pending:
            task.cancel()
        if not pending:
            return
        done, still_pending = await asyncio.wait(
            pending,
            timeout=self.limits.force_cancel_wait_seconds,
        )
        for task in done:
            with suppress(asyncio.CancelledError, Exception):
                task.result()
        for task in still_pending:
            task.add_done_callback(self._consume_task_result)

    @staticmethod
    def _consume_task_result(task: asyncio.Task[object]) -> None:
        with suppress(asyncio.CancelledError, Exception):
            task.result()

    async def _cleanup(self) -> None:
        self.closing = True
        self._cancel_reset_watchdog()
        await self._close_provider_session()
        with suppress(Exception):
            await self.writer.close()

    async def _close_provider_session(self) -> None:
        provider = self.provider_session
        self.provider_session = None
        if provider is None:
            return
        try:
            async with asyncio.timeout(self.limits.provider_close_timeout_seconds):
                await provider.close()
        except Exception:
            logger.debug(
                "Conversation provider close did not finish cleanly: session_id=%s",
                self.session_id,
            )

    async def _receive_with_idle_timeout(self) -> dict[str, object]:
        try:
            async with asyncio.timeout(self.limits.session_idle_timeout_seconds):
                frame = await self.connection.receive()
        except TimeoutError as exc:
            raise VoiceError(
                "provider_timeout",
                scope="session",
                retryable=False,
                internal_message="Conversation client session was idle",
            ) from exc
        if not isinstance(frame, dict):
            raise VoiceError(
                "invalid_state",
                scope="session",
                retryable=False,
                internal_message="Conversation client frame was invalid",
            )
        if frame.get("type") == "websocket.disconnect":
            raise _ClientDisconnected
        return frame

    def _text_from_frame(self, frame: dict[str, object]) -> str:
        text = frame.get("text")
        if not isinstance(text, str):
            raise VoiceError(
                "invalid_state",
                scope="session",
                retryable=False,
                internal_message="Conversation session must begin with JSON control",
            )
        return text

    def _parse(self, raw: str):
        return parse_client_message(
            raw,
            max_control_frame_bytes=self.limits.max_control_frame_bytes,
            max_system_instruction_bytes=self.limits.max_system_instruction_bytes,
        )

    def _require_provider(self) -> RealtimeConversationProviderSession:
        if self.provider_session is None:
            raise VoiceError(
                "provider_unavailable",
                scope="session",
                retryable=True,
                internal_message="Conversation provider session is unavailable",
            )
        return self.provider_session

    async def _send_error(
        self,
        error: VoiceError,
        *,
        turn_id: str | None = None,
        response_id: str | None = None,
    ) -> None:
        await self.writer.send_json(
            self._error_payload(
                error,
                turn_id=turn_id,
                response_id=response_id,
            )
        )

    async def _try_send_error(self, error: VoiceError) -> None:
        with suppress(Exception):
            await self._send_error(error)

    @staticmethod
    def _error_payload(
        error: VoiceError,
        *,
        turn_id: str | None = None,
        response_id: str | None = None,
    ) -> dict[str, object]:
        payload = error.as_protocol_dict()
        if response_id is not None:
            payload["scope"] = "response"
            payload["response_id"] = response_id
        if turn_id is not None:
            payload["turn_id"] = turn_id
        return payload
