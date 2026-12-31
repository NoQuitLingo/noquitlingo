"""Provider-neutral orchestration for one live caption session."""

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from typing import Mapping, Protocol

from app.services.voice.shared.audio import CONVERSATION_INPUT_PCM_FORMAT
from app.services.voice.shared.errors import (
    ProviderProtocolError,
    ProviderTimeoutError,
    VoiceError,
)
from app.services.voice.shared.ids import new_caption_session_id, new_trace_id
from app.services.voice.shared.profiles import ProviderSessionMetadata
from app.services.voice.shared.runtime import SerializedWebSocketWriter
from app.services.core.observability import log_event

from .models import (
    CaptionEndOfUtterance,
    CaptionMode,
    CaptionProfileResolver,
    CaptionProviderEvent,
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionTranscriptSnapshot,
    RealtimeCaptionAdapter,
    RealtimeCaptionProviderSession,
    ResolvedCaptionProfile,
)
from .protocol import (
    CaptionProtocolViolation,
    InputEndMessage,
    SessionCloseMessage,
    SessionStartMessage,
    input_ended_message,
    parse_client_message,
    session_closed_message,
    session_completed_message,
    session_ready_message,
    transcript_final_message,
    transcript_partial_message,
)

logger = logging.getLogger(__name__)

CaptionAuthorization = Callable[[CaptionMode, ResolvedCaptionProfile], Awaitable[None]]


class RealtimeCaptionConnection(Protocol):
    async def receive(self) -> dict[str, object]: ...

    async def send_json(self, payload: dict[str, object]) -> None: ...

    async def send_bytes(self, payload: bytes) -> None: ...

    async def close(self, code: int = 1000, reason: str = "") -> None: ...


@dataclass(frozen=True)
class RealtimeCaptionLimits:
    max_control_frame_bytes: int = 16 * 1024
    max_input_audio_frame_bytes: int = 32 * 1024
    max_transcript_segment_chars: int = 12_000
    writer_send_timeout_seconds: float = 5.0
    provider_open_timeout_seconds: float = 10.0
    provider_operation_timeout_seconds: float = 5.0
    provider_close_timeout_seconds: float = 2.0
    session_idle_timeout_seconds: float = 120.0
    force_cancel_wait_seconds: float = 0.25

    def __post_init__(self) -> None:
        values = (
            self.max_control_frame_bytes,
            self.max_input_audio_frame_bytes,
            self.max_transcript_segment_chars,
            self.writer_send_timeout_seconds,
            self.provider_open_timeout_seconds,
            self.provider_operation_timeout_seconds,
            self.provider_close_timeout_seconds,
            self.session_idle_timeout_seconds,
            self.force_cancel_wait_seconds,
        )
        if any(value <= 0 for value in values):
            raise ValueError("Realtime caption limits must be positive")
        if self.max_input_audio_frame_bytes % 2:
            raise ValueError("Caption input frame limit must be PCM16 aligned")


class _ClientDisconnected(Exception):
    pass


class _ClientClosed(Exception):
    pass


class RealtimeCaptionModule:
    def __init__(
        self,
        *,
        adapters: Mapping[str, RealtimeCaptionAdapter],
        profile_resolver: CaptionProfileResolver,
        limits: RealtimeCaptionLimits | None = None,
    ) -> None:
        self._adapters = dict(adapters)
        self._profile_resolver = profile_resolver
        self._limits = limits or RealtimeCaptionLimits()

    async def run(
        self,
        connection: RealtimeCaptionConnection,
        *,
        user_id: str,
        authorize: CaptionAuthorization | None = None,
    ) -> None:
        session = _CaptionSession(
            connection=connection,
            adapters=self._adapters,
            profile_resolver=self._profile_resolver,
            limits=self._limits,
            user_id=user_id,
            authorize=authorize,
        )
        await session.run()


class _CaptionSession:
    def __init__(
        self,
        *,
        connection: RealtimeCaptionConnection,
        adapters: Mapping[str, RealtimeCaptionAdapter],
        profile_resolver: CaptionProfileResolver,
        limits: RealtimeCaptionLimits,
        user_id: str,
        authorize: CaptionAuthorization | None,
    ) -> None:
        self.connection = connection
        self.authorize = authorize
        self.check_authority: Callable[[], Awaitable[None]] | None = None
        self.adapters = adapters
        self.profile_resolver = profile_resolver
        self.limits = limits
        self.user_id = user_id
        self.session_id = new_caption_session_id()
        self.trace_id = new_trace_id()
        self.writer = SerializedWebSocketWriter(
            connection,
            send_timeout_seconds=limits.writer_send_timeout_seconds,
            max_binary_frame_bytes=limits.max_input_audio_frame_bytes,
        )
        self.profile: ResolvedCaptionProfile | None = None
        self.provider_session: RealtimeCaptionProviderSession | None = None
        self.mode: CaptionMode = "dictation"
        self.max_seconds = 0
        self.max_audio_bytes = 0
        self.input_audio_bytes = 0
        self.input_ended = False
        self.input_deadline: float | None = None
        self.drain_seconds = 0.0
        self.drain_timeout: asyncio.Timeout | None = None
        self.client_detached = False
        self.input_end_reason: str | None = None
        self.input_error: VoiceError | None = None
        self.input_end_lock = asyncio.Lock()
        self.current_segment_id = 1
        self.current_revision = 0
        self.current_partial = ""
        self.final_segments: list[str] = []
        self.completed = False

    async def run(self) -> None:
        tasks: set[asyncio.Task[object]] = set()
        try:
            start = await self._receive_start()
            self.mode = start.mode
            profile = self.profile_resolver.resolve(self.user_id, start.mode)
            self.profile = profile
            if self.authorize is not None:
                authorize = self.authorize

                async def check_authority() -> None:
                    await authorize(start.mode, profile)

                self.check_authority = check_authority
                await check_authority()
            self.max_seconds = profile.max_seconds_for(start.mode)
            adapter = self.adapters.get(self.profile.provider_id)
            if adapter is None:
                raise VoiceError(
                    "provider_disabled",
                    scope="session",
                    retryable=False,
                    internal_message="Caption profile adapter is not registered",
                )
            metadata = ProviderSessionMetadata(
                session_id=self.session_id,
                trace_id=self.trace_id,
                user_id=self.user_id,
                profile_id=self.profile.id,
                secret_ref=self.profile.secret_ref,
                before_buffered_audio_send=self.check_authority,
            )
            try:
                async with asyncio.timeout(self.limits.provider_open_timeout_seconds):
                    from app.services.usage.live import (
                        MeteredLiveSession,
                        open_metered_session,
                    )

                    self.provider_session = await open_metered_session(
                        "realtime_captions",
                        adapter,
                        self.profile.settings,
                        metadata,
                        max_seconds=self.max_seconds,
                        caption_mode=start.mode,
                        **(
                            {"before_open": self.check_authority}
                            if self.check_authority
                            else {}
                        ),
                    )
            except TimeoutError as exc:
                raise ProviderTimeoutError("Caption provider open timed out") from exc

            if self.check_authority is not None:
                await self.check_authority()
            if isinstance(self.provider_session, MeteredLiveSession):
                self.max_seconds = self.provider_session.duration
                self.drain_seconds = self.provider_session.caption_drain_seconds
                if self.drain_seconds:
                    self.input_deadline = self.provider_session.deadline
            self.max_audio_bytes = (
                self.max_seconds
                * CONVERSATION_INPUT_PCM_FORMAT.sample_rate_hz
                * CONVERSATION_INPUT_PCM_FORMAT.channels
                * 2
            )
            await self._send_to_client(
                session_ready_message(
                    session_id=self.session_id,
                    mode=self.mode,
                    input_audio=CONVERSATION_INPUT_PCM_FORMAT,
                    max_seconds=self.max_seconds,
                )
            )
            log_event(
                logger,
                "realtime_caption.session_ready",
                fields={
                    "session_id": self.session_id,
                    "mode": self.mode,
                    "provider_id": self.profile.provider_id,
                    "max_seconds": self.max_seconds,
                },
            )
            client = asyncio.create_task(
                self._client_loop(), name=f"caption-client-{self.session_id}"
            )
            provider = asyncio.create_task(
                self._provider_loop(), name=f"caption-provider-{self.session_id}"
            )
            tasks = {client, provider}
            # Either task can finish input (including provider endpointing).
            # Keep the sole provider reader alive until a terminal or timeout.
            try:
                async with asyncio.timeout(None) as self.drain_timeout:
                    done, _ = await asyncio.wait(
                        tasks, return_when=asyncio.FIRST_COMPLETED
                    )
                    if client in done:
                        client.result()
                    await provider
            except TimeoutError as exc:
                if not self.drain_seconds:
                    raise
                raise ProviderTimeoutError("Caption terminal timed out") from exc
        except _ClientDisconnected:
            pass
        except _ClientClosed:
            with suppress(Exception):
                await self.writer.send_json(session_closed_message(self.session_id))
        except CaptionProtocolViolation as exc:
            await self._try_send_error(exc)
        except VoiceError as exc:
            await self._try_send_error(exc)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "Realtime caption session failed: session_id=%s error_type=%s",
                self.session_id,
                type(exc).__name__,
            )
            await self._try_send_error(
                VoiceError(
                    "internal_error",
                    scope="session",
                    retryable=False,
                    internal_message="Unhandled realtime caption session failure",
                )
            )
        finally:
            log_event(
                logger,
                "realtime_caption.session_closed",
                fields={
                    "session_id": self.session_id,
                    "input_audio_bytes": self.input_audio_bytes,
                    "input_ended": self.input_ended,
                    "input_end_reason": self.input_end_reason,
                    "completed": self.completed,
                },
            )
            await self._cancel_tasks(tasks)
            await self._close_provider()
            with suppress(Exception):
                await self.writer.close()
            with suppress(Exception):
                await self.connection.close(code=1000, reason="")

    async def _receive_start(self) -> SessionStartMessage:
        frame = await self._receive_with_idle_timeout()
        text = frame.get("text")
        if not isinstance(text, str):
            raise CaptionProtocolViolation(
                internal_message="Caption session must begin with JSON control"
            )
        message = self._parse(text)
        if not isinstance(message, SessionStartMessage):
            raise CaptionProtocolViolation(
                internal_message="Caption session must begin with session.start"
            )
        return message

    async def _send_to_client(self, message: dict[str, object]) -> None:
        if self.client_detached:
            return
        try:
            await self.writer.send_json(message)
        except Exception:
            # A disconnect may surface first on send, even after input.end
            # when the client reader has stopped. Do not lose the receipt.
            if not self.drain_seconds:
                raise
            self.client_detached = True

    async def _client_loop(self) -> None:
        try:
            if self.client_detached:
                raise _ClientDisconnected
            await self._read_frames()
        except (_ClientDisconnected, _ClientClosed) as exc:
            if not self.drain_seconds:
                raise
            self.client_detached = True
            if isinstance(exc, _ClientClosed):
                with suppress(Exception):
                    await self.writer.send_json(session_closed_message(self.session_id))
            await self._finish_input("client_stop")

    async def _read_frames(self) -> None:
        while not (self.input_ended and self.drain_seconds):
            # Bound only the receive, never cancel an in-flight PCM submission
            # to meet a wall deadline. The meter checks again before sending.
            remaining = (
                self.input_deadline - time.monotonic()
                if self.input_deadline is not None
                else None
            )
            if remaining is not None and remaining <= 0:
                await self._finish_input("max_duration")
                return
            try:
                async with asyncio.timeout(remaining):
                    frame = await self._receive_with_idle_timeout()
            except TimeoutError:
                await self._finish_input("max_duration")
                return
            except ProviderTimeoutError as exc:
                if not self.drain_seconds:
                    raise
                self.input_error = exc
                await self._finish_input("client_stop")
                return
            audio = frame.get("bytes")
            if isinstance(audio, bytes):
                await self._send_audio(audio)
                continue
            text = frame.get("text")
            if not isinstance(text, str):
                raise CaptionProtocolViolation(
                    internal_message="Caption client frame must be JSON or binary PCM"
                )
            message = self._parse(text)
            if isinstance(message, InputEndMessage):
                await self._finish_input("client_stop")
            elif isinstance(message, SessionCloseMessage):
                raise _ClientClosed
            else:
                raise CaptionProtocolViolation(
                    internal_message="Caption session.start may only be sent once"
                )

    async def _send_audio(self, audio: bytes) -> None:
        from app.services.usage.live import UsageVoiceError

        if self.input_ended:
            return
        if not audio or len(audio) > self.limits.max_input_audio_frame_bytes:
            raise VoiceError(
                "audio_format_invalid",
                scope="session",
                retryable=False,
                internal_message="Caption audio frame size is invalid",
            )
        if len(audio) % 2:
            raise VoiceError(
                "audio_format_invalid",
                scope="session",
                retryable=False,
                internal_message="Caption PCM16 frame ended on a partial sample",
            )

        remaining = self.max_audio_bytes - self.input_audio_bytes
        if remaining <= 0:
            await self._finish_input("max_duration")
            return
        accepted = audio[: remaining - (remaining % 2)]
        if accepted:
            is_first_audio = self.input_audio_bytes == 0
            try:
                # Dictation endpointing can race an in-flight PCM submission.
                async with self.input_end_lock:
                    if self.input_ended or self.client_detached:
                        return
                    if self.check_authority is not None:
                        await self.check_authority()
                    async with asyncio.timeout(
                        self.limits.provider_operation_timeout_seconds
                    ):
                        await self._require_provider().send_audio(accepted)
            except UsageVoiceError as exc:
                # A refused extension did not submit this frame. Drain the funded
                # prefix to a real terminal before reporting the admission error.
                if (
                    self.input_deadline is None
                    or time.monotonic() < self.input_deadline
                ):
                    self.input_error = exc
                await self._finish_input("max_duration")
                return
            except TimeoutError as exc:
                raise ProviderTimeoutError("Caption audio send timed out") from exc
            self.input_audio_bytes += len(accepted)
            if is_first_audio:
                log_event(
                    logger,
                    "realtime_caption.first_audio",
                    fields={
                        "session_id": self.session_id,
                        "frame_bytes": len(accepted),
                    },
                )
        if len(accepted) < len(audio) or self.input_audio_bytes >= self.max_audio_bytes:
            await self._finish_input("max_duration")

    async def _finish_input(self, reason: str) -> None:
        async with self.input_end_lock:
            if self.input_ended:
                return
            self.input_ended = True
            self.input_end_reason = reason
            if self.check_authority is not None:
                await self.check_authority()
            try:
                async with asyncio.timeout(
                    self.limits.provider_operation_timeout_seconds
                ):
                    await self._require_provider().finish_input()
            except TimeoutError as exc:
                raise ProviderTimeoutError(
                    "Caption input finalization timed out"
                ) from exc
            if self.drain_seconds and self.drain_timeout is not None:
                self.drain_timeout.reschedule(
                    asyncio.get_running_loop().time() + self.drain_seconds
                )
            await self._send_to_client(input_ended_message(reason))

    async def _provider_loop(self) -> None:
        saw_terminal = False
        async for event in self._require_provider().events():
            if not self.client_detached or isinstance(event, CaptionProviderTerminal):
                await self._handle_provider_event(event)
            if isinstance(event, CaptionProviderTerminal):
                saw_terminal = True
                break
            if self.client_detached and not self.input_ended:
                await self._finish_input("client_stop")
        if not saw_terminal:
            raise ProviderProtocolError(
                "Caption provider event stream ended without a terminal event"
            )

    async def _handle_provider_event(self, event: CaptionProviderEvent) -> None:
        if isinstance(event, CaptionTranscriptSnapshot):
            await self._publish_partial(event.text)
            return
        if isinstance(event, CaptionTranscriptFinal):
            await self._publish_final(event.text)
            return
        if isinstance(event, CaptionEndOfUtterance):
            if self.mode == "dictation" and not self.input_ended:
                await self._finish_input("end_of_utterance")
            return
        if isinstance(event, CaptionProviderTerminal):
            if not self.input_ended:
                self.input_ended = True
                self.input_end_reason = "provider_end"
                await self._send_to_client(input_ended_message("provider_end"))
            await self._complete()
            return
        raise ProviderProtocolError("Unknown realtime caption provider event")

    async def _publish_partial(self, text: str) -> None:
        normalized = self._bounded_text(text)
        if normalized == self.current_partial:
            return
        self.current_partial = normalized
        self.current_revision += 1
        await self._send_to_client(
            transcript_partial_message(
                segment_id=self.current_segment_id,
                revision=self.current_revision,
                text=normalized,
            )
        )

    async def _publish_final(self, text: str) -> None:
        normalized = self._bounded_text(text or self.current_partial)
        if not normalized:
            return
        await self._send_to_client(
            transcript_final_message(
                segment_id=self.current_segment_id,
                text=normalized,
            )
        )
        self.final_segments.append(normalized)
        self.current_segment_id += 1
        self.current_revision = 0
        self.current_partial = ""

    async def _complete(self) -> None:
        if self.input_error is not None:
            raise self.input_error
        if self.completed:
            return
        if self.current_partial:
            await self._publish_final(self.current_partial)
        self.completed = True
        await self._send_to_client(
            session_completed_message(
                text=_join_transcript_segments(self.final_segments),
                reason=self.input_end_reason or "provider_end",
            )
        )

    def _bounded_text(self, text: str) -> str:
        if not isinstance(text, str):
            raise ProviderProtocolError("Caption provider returned non-text transcript")
        return text[: self.limits.max_transcript_segment_chars]

    async def _receive_with_idle_timeout(self) -> dict[str, object]:
        try:
            async with asyncio.timeout(self.limits.session_idle_timeout_seconds):
                frame = await self.connection.receive()
        except TimeoutError as exc:
            raise ProviderTimeoutError("Caption client session was idle") from exc
        if not isinstance(frame, dict):
            raise CaptionProtocolViolation(
                internal_message="Caption client frame was invalid"
            )
        if frame.get("type") == "websocket.disconnect":
            raise _ClientDisconnected
        return frame

    def _parse(self, raw: str):
        return parse_client_message(
            raw,
            max_control_frame_bytes=self.limits.max_control_frame_bytes,
        )

    def _require_provider(self) -> RealtimeCaptionProviderSession:
        if self.provider_session is None:
            raise VoiceError(
                "provider_unavailable",
                scope="session",
                retryable=True,
                internal_message="Caption provider session is unavailable",
            )
        return self.provider_session

    async def _try_send_error(self, error: VoiceError) -> None:
        if self.client_detached:
            return
        with suppress(Exception):
            await self.writer.send_json(error.as_protocol_dict())

    async def _close_provider(self) -> None:
        provider = self.provider_session
        self.provider_session = None
        if provider is None:
            return
        try:
            async with asyncio.timeout(self.limits.provider_close_timeout_seconds):
                await provider.close()
        except Exception:
            logger.debug(
                "Caption provider close did not finish cleanly: session_id=%s",
                self.session_id,
            )

    async def _cancel_tasks(self, tasks: set[asyncio.Task[object]]) -> None:
        pending = {task for task in tasks if not task.done()}
        for task in tasks - pending:
            self._consume_task_result(task)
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


def _join_transcript_segments(segments: list[str]) -> str:
    result = ""
    for raw_segment in segments:
        segment = raw_segment.strip()
        if not segment:
            continue
        if not result:
            result = segment
            continue
        previous = result[-1]
        first = segment[0]
        needs_space = (
            previous.isascii()
            and (previous.isalnum() or previous in ".!?,:;")
            and first.isascii()
            and first.isalnum()
        )
        result += (" " if needs_space else "") + segment
    return result
