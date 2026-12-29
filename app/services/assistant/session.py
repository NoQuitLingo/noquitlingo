"""An admitted conversation outlives a transport, not its account, grant or journal."""

import asyncio
import logging
import time
from collections import deque
from contextlib import suppress
from dataclasses import dataclass
from typing import cast
from uuid import uuid4

from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect
from app.language_core import canonicalize_text, tokenize
from app.models import assistant as m
from app.services.core.observability import log_event
from app.services.voice.realtime_conversation.models import (
    ConversationAudioChunk,
    ConversationResponseTerminal,
    ConversationTranscriptDelta,
    ConversationUsage,
)
from app.services.voice.shared.errors import (
    ProviderProtocolError,
    ProviderRateLimitedError,
)
from .camera import prepare_jpeg
from .catalog import SERVER, admitted, failure
from .compact_audio import encode as encode_audio
from .configured import PROFILES, AssistantModels, available_models
from .live_diagnostics import LiveDiagnostics
from .provider import (
    CameraSession,
    Cancelled,
    LiveSession,
    PlaybackItem,
    PlaybackSession,
    Recovered,
    Recovering,
    Requested,
    SpeechDone,
    UserSpeech,
)

CAMERA_PERMISSIONS: dict[m.ProviderId, str] = {
    "gemini": "share_camera_with_google_for_session",
    "openai": "share_camera_with_openai_realtime_for_session",
    "openai_live": "share_camera_with_openai_live_for_session",
}

PLAYBACK_TOOLS = {"play", "pause", "seek", "set_speed", "repeat_segment"}
WORD_TOOLS = {"lookup_word", "save_word"}
LEXICAL_TOOLS = WORD_TOOLS | {
    "word_activity",
    "list_highlights",
    "due_review_words",
    "find_highlight",
}
SOURCE_TOOLS = (
    PLAYBACK_TOOLS
    | WORD_TOOLS
    | {
        "previous_sentence",
        "next_sentence",
    }
)


def initial_tools(start):
    return {
        name: tool
        for name, tool in admitted(start.capabilities).items()
        if name not in LEXICAL_TOOLS
        and (start.available is None or name in start.available)
    }


def share_snapshot(snapshot, actions):
    read = "read_context" in actions
    player = snapshot.player if read or PLAYBACK_TOOLS & actions.keys() else None
    if player and not read and "repeat_segment" not in actions:
        player = player.model_copy(update={"segment": None})
    return snapshot.model_copy(
        update={
            "actions": list(actions),
            "scene": snapshot.scene if read else "lobby",
            "learning_language": snapshot.learning_language
            if read or LEXICAL_TOOLS & actions.keys()
            else None,
            "source_id": snapshot.source_id
            if read or SOURCE_TOOLS & actions.keys()
            else None,
            "sentence": snapshot.sentence if read else None,
            "selection": snapshot.selection if read else None,
            "page": snapshot.page if read else None,
            "player": player,
            "timezone": snapshot.timezone
            if {"device_context", "recorded_study_time"} & actions.keys()
            else "UTC",
        }
    )


def uid():
    return uuid4().hex


@dataclass
class Entry:
    request: Requested
    call: m.ToolCall
    receipt: asyncio.Future
    task: asyncio.Task | None = None
    dispatched: bool = False
    cancelled: bool = False
    result: m.Success | m.Failure | None = None


def confirms(action, result):
    if isinstance(result, m.Failure):
        return True
    data = result.data
    if data.name != action.name:
        return False
    if isinstance(action, m.LessonCommand):
        if isinstance(data, m.PlaybackState):
            return data.source_id == action.source_id and data.playing == (
                action.name == "play"
            )
        return data.target.source_id == action.source_id
    if isinstance(action, m.WordCommand):
        return (
            data.source_id == action.source_id
            and data.learning_language == action.learning_language
            and canonicalize_text(data.word, action.learning_language)
            == canonicalize_text(action.word, action.learning_language)
        )
    if isinstance(action, m.SetSpeed):
        return (
            data.source_id == action.source_id
            and abs(data.applied_speed - action.speed) < 0.001
        )
    if isinstance(action, m.Seek):
        return (
            data.source_id == action.source_id
            and abs(data.position_sec - action.position_sec) <= 0.35
        )
    if isinstance(action, m.RepeatSegment):
        return (
            data.segment == action.segment
            and abs(data.stopped_at_sec - action.segment.end_sec) <= 0.4
        )
    if isinstance(action, m.OpenDestination):
        return data.target == action.target
    return True


def provider_close(exc):
    # Return only our own codes. SDK messages can contain media, input or credentials.
    if isinstance(exc, ProviderRateLimitedError) or getattr(exc, "code", None) in (
        429,
        1013,
    ):
        return 1013, "provider_busy"
    if isinstance(exc, (ProviderProtocolError, ValueError)):
        return 1011, "provider_response"
    return 1011, "provider_ended"


def negotiate_camera(start: m.Start, scope: str) -> m.CameraLimits | None:
    """Negotiate capture support before opening a provider, never grant sharing."""
    if start.camera_version is None:
        return None
    if scope == "lab-chat":
        raise ValueError("text_only")
    if not PROFILES[start.model_id].supports_camera:
        return None
    if start.camera_version == 2 and scope in {"product", "lab-live"}:
        return m.SPEECH_CAMERA_LIMITS
    if (
        start.camera_version == 1
        and scope == "lab-scripted"
        and start.provider == "gemini"
    ):
        return m.CAMERA_LIMITS
    raise ValueError("camera_not_admitted")


class Conversation:
    def __init__(
        self,
        user_id: str,
        start: m.Start,
        provider: LiveSession,
        *,
        server_executor,
        models: AssistantModels | None = None,
        camera_limits: m.CameraLimits | None = None,
        audio_enabled=True,
        scope="product",
    ):
        self.scope = scope
        self.audio_enabled = audio_enabled
        self.user = user_id
        self.start = start
        self.provider = provider
        diagnostics = getattr(provider, "live_diagnostics", None)
        self.diagnostics = (
            diagnostics if isinstance(diagnostics, LiveDiagnostics) else None
        )
        self.models = models
        self.profile = PROFILES[start.model_id]
        self.duplex = self.profile.conversation_mode == "full_duplex"
        self.recovering = False
        self.playback: set[str] = set()
        self.output_item = None
        self.clocked = (
            cast(PlaybackSession, provider)
            if self.profile.playback_mode == "tracked_items"
            else None
        )
        if self.clocked:
            self.clocked.can_recover = self.can_recover
        self.execute_server = server_executor
        self.policy = admitted(start.capabilities)
        self.tools = initial_tools(start)
        self.tool_revision = 0
        self.context_revision = -1
        self.learning_language = None
        self.word_source = None
        self.segments = []
        self.targets = deque(maxlen=64)
        self.by_provider: dict[str, Entry] = {}
        self.by_call: dict[str, Entry] = {}
        self.seen = deque(maxlen=512)
        self.turn = uid()
        self.active_turn = False
        self.last_turn_activity = time.monotonic()
        self.muted = False
        self.waiting_text: deque[str] = deque()
        self.closed = False
        self.close_status: tuple[int, str] | None = None
        self.socket = None
        self.transport_owner = (
            None  # retained during grace; an older handler cannot retire a reattachment
        )
        self.attached = asyncio.Event()
        self.detached = asyncio.Event()
        self.trace_server_calls = False
        self.compact_audio = False
        self.writer = asyncio.Lock()
        self.output_task = None
        self.usage = {}
        self.camera_limits = camera_limits
        self.camera_active = False
        self.last_frame = float("-inf")
        self.camera_frames = self.camera_bytes = 0

    def can_recover(self):
        # The adapter also checks its own input buffer, responses and tool batches.
        return (
            self.profile.supports_recovery
            and not self.closed
            and self.attached.is_set()
            and not self.active_turn
            and not self.muted
            and not self.waiting_text
            and not self.playback
            and self.models is not None
            and available_models(self.user).get(self.start.model_id) == self.models
            and all(
                e.result is not None
                and e.result.status != "outcome_unknown"
                and (not e.task or e.task.done())
                for e in self.by_call.values()
            )
        )

    def envelope(self):
        return dict(
            protocol_version=2,
            session_id=self.start.session_id,
            generation=self.start.generation,
            event_id=uid(),
        )

    async def emit(self, value):
        async with self.writer:
            ws = self.socket
            if (
                self.closed
                or ws is None
                or (not self.attached.is_set() and not isinstance(value, m.Ready))
            ):
                return False
            if self.diagnostics:
                self.diagnostics.client_write_at = time.monotonic()
            try:
                if isinstance(value, bytes):
                    packet = encode_audio(value) if self.compact_audio else value
                    await ws.send_bytes(packet)
                    if self.diagnostics:
                        self.diagnostics.output_wire_bytes += len(packet)
                else:
                    await ws.send_text(value.model_dump_json(exclude_unset=True))
                if self.diagnostics:
                    self.diagnostics.wrote(value)
                return True
            except (WebSocketDisconnect, RuntimeError, OSError) as exc:
                if self.diagnostics:
                    self.diagnostics.failure("client_write", exc)
                self.detach(ws)
                return False
            finally:
                if self.diagnostics:
                    self.diagnostics.client_write_at = None

    def detach(self, ws):
        if self.socket is ws:
            if self.diagnostics:
                self.diagnostics.attached = False
                self.diagnostics.mic.last_at = None
                self.diagnostics.event("detached")
            self.socket = None
            self.camera_active = False  # reattachment never restores a camera grant
            self.attached.clear()
            self.detached.set()
            self.output_item = None

    async def send_waiting_text(self):
        # This is unsent input, never a replay. A reconnect may only release it
        # to this same admitted provider after the muted turn has ended.
        if (
            self.waiting_text
            and not self.closed
            and self.attached.is_set()
            and not self.active_turn
        ):
            self.active_turn = True
            await self.provider.send_text(self.waiting_text.popleft())

    async def attach(self, ws, *, trace_server_calls=False, compact_audio=False):
        if self.socket is not None or self.closed:
            raise ValueError("session_busy")
        self.trace_server_calls = trace_server_calls
        self.compact_audio = (
            compact_audio and self.profile.playback_mode == "continuous"
        )
        self.socket = self.transport_owner = ws
        self.detached.clear()
        # No clock survives a socket drop. Never acknowledge unheard audio or
        # resume binary output in the middle of a playback item.
        if self.clocked and self.output_task is not None:
            await self.clocked.discard_input()
            for playback_id in list(self.playback):
                await self.clocked.report_playback(playback_id, 0, True)
                self.playback.discard(playback_id)
        ids = [
            key
            for key, e in self.by_call.items()
            if e.dispatched and not e.receipt.done() and e.result is None
        ]
        offer = {"camera": self.camera_limits} if self.camera_limits else {}
        if not await self.emit(
            m.Ready(
                **self.envelope(),
                type="session.ready",
                profile=self.profile,
                reconcile=ids,
                **offer,
            )
        ):
            raise WebSocketDisconnect(code=1006)
        self.attached.set()
        if self.diagnostics:
            self.diagnostics.attached = True
            self.diagnostics.event(
                "attached",
                platform=self.start.platform,
                resumed=self.output_task is not None,
                audio_enabled=self.audio_enabled,
                compact_audio=self.compact_audio,
            )
        if self.output_task is None:
            self.output_task = asyncio.create_task(self.pump())
        await self.send_waiting_text()

    def remember(self, result):
        if not isinstance(result, m.Success):
            return
        data = result.data
        if isinstance(data, m.ContextWindow):
            self.segments = data.segments
        elif isinstance(data, m.SearchResult):
            self.targets.extend(e.target for e in data.entries)
        elif isinstance(data, m.RecordedTime):
            self.targets.append(data.target)

    async def request(self, request):
        if self.profile.tool_mode == "delegated" and request.group_id is None:
            raise ProviderProtocolError()
        existing = self.by_provider.get(request.id)
        if existing:
            if existing.request != request:
                raise ValueError("provider_id_reused")
            if (
                existing.result is not None
                and not existing.cancelled
                and self.attached.is_set()
            ):
                await self.provider.submit(request, existing.result)
            return
        if not self.attached.is_set() or self.muted:
            await self.provider.submit(request, failure("denied", "not_admitted"))
            return
        if (
            len(self.by_call) >= 128
            or sum(not e.task.done() for e in self.by_call.values() if e.task) >= 8
        ):
            await self.provider.submit(request, failure("denied", "capacity"))
            return
        tool = self.tools.get(request.name)
        if tool is None:
            await self.provider.submit(request, failure("unsupported", "not_available"))
            return
        try:
            if "name" in request.arguments:
                raise ValueError
            action = tool.model.model_validate(
                {"name": request.name, **request.arguments}
            )
            if isinstance(action, m.WordCommand):
                key = canonicalize_text(action.word, action.learning_language)
                if not key or [
                    part.text for part in tokenize(key, action.learning_language)
                ] != [key]:
                    raise ValueError
        except (ValidationError, ValueError):
            await self.provider.submit(request, failure("failed", "invalid_arguments"))
            return
        if (
            isinstance(action, m.OpenDestination) and action.target not in self.targets
        ) or (
            isinstance(action, m.RepeatSegment) and action.segment not in self.segments
        ):
            await self.provider.submit(request, failure("stale", "target_changed"))
            return
        deadline = 70 if isinstance(action, m.RepeatSegment) else 12
        call = m.ToolCall(
            **self.envelope(),
            type="tool.call",
            call_id=uid(),
            turn_id=request.group_id or self.turn,
            tool_version=1,
            deadline_ms=int((time.time() + deadline) * 1000),
            action=action,
        )
        # A Realtime response may batch speed and replay. Both clients have
        # one player command slot; never race the rate change or guess its result.
        speed = None
        if self.clocked and isinstance(action, m.RepeatSegment):
            speed = next(
                (
                    prior
                    for prior in reversed(self.by_call.values())
                    if prior.call.turn_id == self.turn
                    and isinstance(prior.call.action, m.SetSpeed)
                    and prior.call.action.source_id == action.segment.source_id
                ),
                None,
            )
        e = Entry(request, call, asyncio.get_running_loop().create_future())
        self.by_provider[request.id] = self.by_call[call.call_id] = e
        e.task = asyncio.create_task(self.run_tool(e, deadline, speed))

    async def run_tool(self, e, deadline, speed=None):
        try:
            async with asyncio.timeout(deadline):
                if speed and speed.task and not speed.task.done():
                    await asyncio.shield(speed.task)
                if speed and (
                    not isinstance(speed.result, m.Success) or speed.cancelled
                ):
                    result = failure("denied", "not_admitted")
                elif speed and e.call.action.segment not in self.segments:
                    result = failure("stale", "target_changed")
                elif e.call.action.name in LEXICAL_TOOLS and (
                    e.call.action.learning_language != self.learning_language
                    or isinstance(e.call.action, m.WordCommand)
                    and e.call.action.source_id != self.word_source
                ):
                    result = failure("stale", "target_changed")
                elif e.call.action.name in SERVER:
                    result = await self.execute_server(e.call.action, self.user)
                elif self.socket is None or not self.attached.is_set() or e.cancelled:
                    result = failure("cancelled", "cancelled")
                else:
                    # Once offered to the socket we cannot infer whether execution happened.
                    e.dispatched = True
                    await self.emit(e.call)
                    result = await asyncio.shield(e.receipt)
        except asyncio.CancelledError:
            return
        except TimeoutError:
            result = (
                failure("outcome_unknown", "unconfirmed")
                if e.dispatched
                else failure("timed_out", "deadline")
            )
            if e.dispatched:
                await self.cancel(e, "deadline", suppress_result=False)
        except Exception:
            result = (
                failure("outcome_unknown", "unconfirmed")
                if e.dispatched
                else failure("failed", "not_available")
            )
        e.result = result
        if self.closed:
            return
        if not e.cancelled:
            self.remember(result)
        # A failed server-result send can itself detach the transport. Preserve
        # the computed result; don't rerun its query or publish it while absent.
        try:
            while not self.closed and not e.cancelled:
                await self.attached.wait()
                if self.closed or e.cancelled:
                    return
                if e.call.action.name in SERVER:
                    # For lab inspectors, pair the validated request with its receipt, even after
                    # reattachment. It is not dispatched: a client cannot complete a server tool.
                    if self.trace_server_calls and not await self.emit(e.call):
                        continue
                    if not await self.emit(
                        m.ToolResult(
                            **self.envelope(),
                            type="tool.result",
                            call_id=e.call.call_id,
                            result=result,
                        )
                    ):
                        continue
                if self.socket is not None:
                    if e.call.action.name not in self.tools:
                        result = e.result = failure("denied", "not_admitted")
                    await self.provider.submit(e.request, result)
                    return
        except Exception as exc:
            if self.scope == "lab-live":
                await self.close(*provider_close(exc))
            else:
                await self.close(cause="tool_failure")

    async def cancel(self, e, reason, *, suppress_result=True):
        if suppress_result:
            # A provider cancellation retires publication, not an already committed receipt.
            e.cancelled = True
        if e.result is not None or (e.dispatched and e.receipt.done()):
            return
        if e.dispatched:
            await self.emit(
                m.Cancel(
                    **self.envelope(),
                    type="tool.cancel",
                    call_id=e.call.call_id,
                    reason=reason,
                )
            )
        elif e.task:
            e.task.cancel()
            e.result = failure("cancelled", "cancelled")
            if not e.cancelled and not self.closed and self.attached.is_set():
                await self.provider.submit(e.request, e.result)

    async def receive(self, msg):
        if self.closed or not self.attached.is_set():
            raise ValueError("retired")
        if (
            msg.session_id != self.start.session_id
            or msg.generation != self.start.generation
        ):
            raise ValueError("retired")
        if msg.event_id in self.seen:
            return
        self.seen.append(msg.event_id)
        if self.recovering and isinstance(
            msg, (m.Input, m.Context, m.CameraStart, m.CameraFrame)
        ):
            # In-flight text cannot be replayed or silently acknowledged. Context
            # is requested afresh after the replacement handshake. Drop camera
            # messages from the old grant; recovery releases the client's slot.
            if isinstance(msg, m.Input):
                await self.close(1011, "provider_ended")
            return
        if isinstance(msg, m.PlaybackReport):
            if not self.clocked:
                raise ValueError("unexpected_playback")
            if msg.playback_id not in self.playback:
                return
            self.playback.remove(msg.playback_id)
            await self.clocked.report_playback(
                msg.playback_id, msg.played_ms, msg.interrupted
            )
        elif isinstance(msg, m.ToolResult):
            e = self.by_call.get(msg.call_id)
            if not e or not e.dispatched:
                raise ValueError("unexpected_result")
            if not e.receipt.done():
                result = msg.result
                if isinstance(result, m.Success) and isinstance(
                    result.data, m.ContextWindow
                ):
                    result = m.Success(
                        status="succeeded",
                        data=m.ContextWindow(
                            name="read_context",
                            snapshot=share_snapshot(result.data.snapshot, self.tools),
                            segments=result.data.segments
                            if "read_context" in self.tools
                            else [],
                        ),
                    )
                e.receipt.set_result(
                    result
                    if confirms(e.call.action, result)
                    else failure("outcome_unknown", "unconfirmed")
                )
        elif isinstance(msg, m.Context):
            if msg.snapshot.revision <= self.context_revision:
                return
            self.context_revision = msg.snapshot.revision
            tools = {n: t for n, t in self.policy.items() if n in msg.snapshot.actions}
            self.learning_language = msg.snapshot.learning_language
            self.word_source = msg.snapshot.source_id
            if self.learning_language is None:
                for name in LEXICAL_TOOLS:
                    tools.pop(name, None)
            elif self.word_source is None:
                for name in WORD_TOOLS:
                    tools.pop(name, None)
            changed = tools.keys() != self.tools.keys()
            self.tools = tools
            snapshot = share_snapshot(msg.snapshot, tools)
            p = snapshot.player
            self.segments = [p.segment] if p and p.segment else []
            if changed:
                self.tool_revision += 1
                await self.provider.replace_tools(self.tool_revision, tools)
            if tools or changed:
                await self.provider.append_context(snapshot)
        elif isinstance(msg, m.CameraStart):
            if (
                self.camera_limits is None
                or self.camera_active
                or msg.permission != CAMERA_PERMISSIONS[self.start.provider]
            ):
                raise ValueError("camera_not_admitted")
            self.camera_active = True
        elif isinstance(msg, m.Control) and msg.type == "camera.stop":
            self.camera_active = False
        elif isinstance(msg, m.CameraFrame):
            if not self.camera_active or self.camera_limits is None:
                raise ValueError("camera_not_admitted")
            now = time.monotonic()
            status = "rate_limited"
            if (now - self.last_frame) * 1000 >= self.camera_limits.min_interval_ms:
                self.last_frame = now
                jpeg = prepare_jpeg(msg.data)
                await asyncio.wait_for(
                    cast(CameraSession, self.provider).send_image(jpeg), timeout=4
                )
                self.camera_frames += 1
                self.camera_bytes += len(jpeg)
                status = "accepted"
            await self.emit(
                m.FrameReceipt(
                    **self.envelope(),
                    type="camera.receipt",
                    frame_id=msg.event_id,
                    status=status,
                )
            )
        elif isinstance(msg, m.Input):
            if not self.profile.supports_text:
                raise ValueError("voice_only")
            self.last_turn_activity = time.monotonic()
            if self.duplex:
                # Typed corrections and speech can arrive while a tool is running.
                await self.provider.send_text(msg.text)
            elif self.muted or self.waiting_text:
                if len(self.waiting_text) >= 4:
                    raise ValueError("input_capacity")
                self.waiting_text.append(msg.text)
                await self.send_waiting_text()
            else:
                self.active_turn = True
                await self.provider.send_text(msg.text)
        elif isinstance(msg, m.InputRoute):
            if (
                not self.audio_enabled
                or self.start.platform != "mobile"
                or self.start.provider != "openai"
                or not self.clocked
            ):
                raise ValueError("unexpected_input_route")
            if not self.recovering:
                await self.clocked.set_speakerphone(msg.speakerphone)
        elif isinstance(msg, m.Control) and msg.type == "input.end":
            if not self.audio_enabled:
                raise ValueError("audio_not_admitted")
            if not self.recovering:
                await self.provider.finish_input()
        elif isinstance(msg, m.Control) and msg.type == "response.interrupt":
            if self.duplex:
                # Local output mute is not a request to cancel delegated work.
                raise ValueError("not_turn_based")
            self.waiting_text.clear()
            if self.clocked:
                if not self.recovering:
                    await self.clocked.interrupt()
                return
            self.muted = self.active_turn
            for e in list(self.by_call.values()):
                if e.result is None:
                    # An explicit local interrupt does not cancel a Google BLOCKING call.
                    # Give Google the actual terminal outcome so the muted turn can finish.
                    await self.cancel(e, "interrupted", suppress_result=False)
            await self.emit(m.State(**self.envelope(), type="response.interrupted"))
        elif isinstance(msg, m.Control) and msg.type == "session.stop":
            await self.close(cause="client_stop")
        else:
            raise ValueError("invalid_direction")

    async def pump(self):
        disposition = (1011, "provider_ended")
        if self.diagnostics:
            self.diagnostics.pumping = True
        try:
            async for e in self.provider.events():
                if self.closed:
                    return
                # A continuous stream may carry silence indefinitely. Only user/assistant
                # captions and actual work indicate activity in a duplex session.
                if isinstance(e, (Requested, ConversationTranscriptDelta)) or (
                    not self.duplex
                    and isinstance(
                        e, (ConversationAudioChunk, ConversationResponseTerminal)
                    )
                ):
                    self.last_turn_activity = time.monotonic()
                if isinstance(e, Recovering):
                    if not self.can_recover():
                        raise ConnectionError
                    self.recovering = True
                    self.camera_active = False
                    if not await self.emit(
                        m.State(**self.envelope(), type="session.recovering")
                    ):
                        raise ConnectionError
                elif isinstance(e, Recovered):
                    if not self.recovering or not self.can_recover():
                        raise ConnectionError
                    self.recovering = False
                    self.turn = uid()
                    self.targets.clear()
                    self.segments = []
                    self.learning_language = None
                    self.word_source = None
                    # The client refreshes the permitted snapshot, not conversation history.
                    if not await self.emit(
                        m.State(**self.envelope(), type="session.recovered")
                    ):
                        raise ConnectionError
                elif isinstance(e, PlaybackItem):
                    if not self.clocked or len(self.playback) >= 64:
                        raise ProviderProtocolError()
                    self.output_item = e.id
                    self.playback.add(e.id)
                    if not await self.emit(
                        m.PlaybackItem(
                            **self.envelope(), type="playback.item", playback_id=e.id
                        )
                    ):
                        self.playback.discard(e.id)
                        await self.clocked.report_playback(e.id, 0, True)
                elif isinstance(e, UserSpeech):
                    # This observation never grants microphone or camera permission.
                    if self.clocked or (
                        self.scope in {"lab-live", "product"}
                        and self.start.camera_version == 2
                    ):
                        identity = (
                            {"utterance_id": e.utterance_id} if e.utterance_id else {}
                        )
                        await self.emit(
                            m.UserSpeech(
                                **self.envelope(),
                                type="user.speech",
                                active=e.active,
                                audio_offset_ms=e.audio_offset_ms,
                                **identity,
                            )
                        )
                elif isinstance(e, Requested):
                    if not self.duplex:
                        self.active_turn = True
                    await self.request(e)
                elif isinstance(e, Cancelled):
                    for id_ in e.ids:
                        entry = self.by_provider.get(id_)
                        if entry:
                            await self.cancel(entry, "provider_cancelled")
                elif isinstance(e, ConversationUsage):
                    for meter, quantity in e.quantities.items():
                        self.usage[meter] = self.usage.get(meter, 0) + quantity
                elif isinstance(e, ConversationResponseTerminal):
                    if self.duplex or (self.clocked and e.status == "failed"):
                        raise ProviderProtocolError()
                    self.muted = False
                    self.active_turn = False
                    self.turn = uid()
                    interrupted = e.status == "interrupted" or (
                        self.clocked and e.status == "cancelled"
                    )
                    kind = "response.interrupted" if interrupted else "response.done"
                    await self.emit(m.State(**self.envelope(), type=kind))
                    await self.send_waiting_text()
                elif not self.muted:
                    # User ASR can arrive after the reply. It never starts a new turn.
                    if not self.duplex and not (
                        isinstance(e, ConversationTranscriptDelta) and e.role == "user"
                    ):
                        self.active_turn = True
                    if isinstance(e, ConversationAudioChunk):
                        if self.audio_enabled and (
                            not self.clocked or self.output_item in self.playback
                        ):
                            await self.emit(e.pcm16_24khz_mono)
                    elif isinstance(e, ConversationTranscriptDelta):
                        await self.emit(
                            m.Output(
                                **self.envelope(),
                                type="transcript.delta",
                                role=e.role,
                                text=e.text[:4096],
                                **(
                                    {"utterance_id": e.utterance_id}
                                    if e.utterance_id
                                    else {}
                                ),
                            )
                        )
                    elif isinstance(e, SpeechDone):
                        await self.emit(m.State(**self.envelope(), type="speech.done"))
        except Exception as exc:
            # An SDK exception may carry the original wire message. Don't leak
            # inputs through an unobserved background-task traceback.
            log_event(
                logging.getLogger(__name__),
                "assistant.provider_stream_ended",
                level=logging.WARNING,
                fields={"model": self.start.model_id, "error_type": type(exc).__name__},
            )
            disposition = provider_close(exc)
        finally:
            if self.diagnostics:
                self.diagnostics.pumping = False
            if not self.closed:
                if self.scope == "lab-live":
                    await self.close(*disposition)
                else:
                    with suppress(Exception):
                        await self.emit(m.State(**self.envelope(), type="session.lost"))
                    await self.close(cause=disposition[1])

    async def close(self, code=1000, reason="", *, cause=None):
        if self.closed:
            return
        self.closed = True
        # Preserve our disposition before ws.close() can echo as a peer disconnect.
        self.close_status = (code, cause or reason or "server_close")
        if self.diagnostics:
            self.diagnostics.attached = False
            self.diagnostics.event("closing", code=code, cause=self.close_status[1])
        self.camera_active = False
        if self.camera_frames:
            logging.getLogger(__name__).info(
                "assistant.camera.closed frames=%d jpeg_bytes=%d image_input_tokens=%s video_input_tokens=%s",
                self.camera_frames,
                self.camera_bytes,
                self.usage.get("image_input_tokens"),
                self.usage.get("video_input_tokens"),
            )
        self.waiting_text.clear()
        self.playback.clear()
        self.attached.set()
        self.detached.set()
        ws, self.socket = self.socket, None
        self.transport_owner = None
        tasks = [
            task
            for task in [self.output_task, *(e.task for e in self.by_call.values())]
            if task and task is not asyncio.current_task()
        ]
        for task in tasks:
            task.cancel()

        async def finish_provider():
            # The provider's final usage drain must be the only remaining reader.
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                totals = await self.provider.close()
                if totals is not None:
                    self.usage.update(totals)
            finally:
                self.by_call.clear()
                self.by_provider.clear()
                self.targets.clear()
                self.segments.clear()

        # Start the client close frame immediately, but don't leave a billable
        # upstream pacing while ASGI waits for a slow peer to acknowledge it.
        finishing = asyncio.create_task(finish_provider())
        try:
            if ws:
                with suppress(Exception):
                    await ws.close(code=code, reason=reason)
        finally:
            await finishing
