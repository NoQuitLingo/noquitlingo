"""GPT-Live primary WebSocket with Responses delegation, not a Realtime turn loop."""

import asyncio
import base64
import json
import logging
from collections import deque
from collections.abc import AsyncIterator, Mapping
from uuid import uuid4

from websockets.asyncio.client import ClientConnection

from app.models import assistant as m
from app.services.assistant.catalog import Tool, failure
from app.services.assistant.configured import AssistantModels
from app.services.assistant.provider import Event, Requested
from app.services.core.llm import llm_service
from app.services.voice.shared.errors import (
    ProviderProtocolError,
    ProviderUnavailableError,
)
from .assistant_live_protocol import (
    BackendResponse,
    Captions,
    Delegations,
    check_session,
    configuration,
    response_tools,
)
from .assistant_openai_protocol import (
    Resampler,
    close_socket,
    decode,
    identity,
    transport_error,
)
from .models import ConversationAudioChunk, ConversationUsage

# The WebSocket requires one rate in both directions. Pace the input clock even
# for a text-only caller; synthesized silence needs no sensor or microphone grant.
_FRAME_MS = 40
_FRAME_BYTES = 24000 * 2 * _FRAME_MS // 1000
_SILENCE = base64.b64encode(bytes(_FRAME_BYTES)).decode("ascii")


class AssistantLiveSession:
    def __init__(
        self, models: AssistantModels, socket: ClientConnection, session_id: str
    ):
        self._models = models
        self._socket = socket
        self._session_id = session_id
        self._writer = asyncio.Lock()
        self._activity_hint: str | None = None
        self._revision = 0
        self._updates: deque[tuple[str, list[dict]]] = deque()
        self._captions = Captions()
        self._responses = Delegations()
        self._pending: dict[str, Requested] = {}
        self._issued: set[str] = set()
        self._needs_response = False
        self._creating = False
        self._pcm = bytearray()
        self._resampler = Resampler()
        self._play_at = 0.0
        self.closed = False
        self.finalized = False
        self.usage: dict[str, int] = {}
        self._input = asyncio.create_task(self._pace_input())

    @classmethod
    async def open(
        cls, models: AssistantModels, tools: Mapping[str, Tool]
    ) -> "AssistantLiveSession":
        socket = None
        try:
            async with asyncio.timeout(12):
                socket = await llm_service.open_assistant_socket("openai_live", models)
                config = configuration(models, tools)
                await socket.send(
                    json.dumps({"type": "session.start", "session": config})
                )
                frame = decode(await socket.recv())
                if frame["type"] != "session.started":
                    raise ProviderProtocolError()
                session_id = check_session(
                    frame["session"], models, config["delegation"]["responses"]["tools"]
                )
                session = cls(models, socket, session_id)
                socket = None
                return session
        except Exception as exc:
            raise transport_error(exc) from None
        finally:
            if socket is not None:
                await close_socket(socket)

    async def _send(self, kind: str, **payload):
        if self.closed or self.finalized:
            raise ProviderUnavailableError()
        try:
            async with asyncio.timeout(5):
                await self._socket.send(json.dumps({"type": kind, **payload}))
        except Exception as exc:
            raise transport_error(exc) from None

    async def send_audio(self, data: bytes):
        if self.closed or self.finalized:
            raise ProviderUnavailableError()
        if not data:
            return
        if not self._pcm:
            # A small jitter buffer absorbs capture callbacks larger than a frame.
            self._play_at = asyncio.get_running_loop().time() + 0.08
            self._resampler = Resampler()
        self._pcm.extend(self._resampler.feed(data))
        if len(self._pcm) > 2 * 24000 * 2:
            # Don't build an increasingly stale conversation or replay an old backlog.
            raise ProviderUnavailableError()

    async def finish_input(self):
        # No audio commit or response.create. Let the last captured samples drain.
        self._resampler = Resampler()

    async def _pace_input(self):
        loop = asyncio.get_running_loop()
        deadline = loop.time()
        try:
            while not self.closed and not self.finalized:
                now = loop.time()
                audio = _SILENCE
                if self._pcm and now >= self._play_at:
                    frame = self._pcm[:_FRAME_BYTES].ljust(_FRAME_BYTES, b"\0")
                    del self._pcm[:_FRAME_BYTES]
                    audio = base64.b64encode(frame).decode("ascii")
                await self._send("session.input_audio.append", audio=audio)
                deadline = max(deadline + _FRAME_MS / 1000, loop.time())
                await asyncio.sleep(deadline - loop.time())
        except Exception:
            # Wake the single event reader. A broken stream is never replaced or replayed.
            await close_socket(self._socket)

    async def _message(self, text: str, *, jpeg: bytes | None = None):
        content = [{"type": "input_text", "text": text}]
        if jpeg is not None:
            encoded = base64.b64encode(jpeg).decode("ascii")
            content.append(
                {
                    "type": "input_image",
                    "image_url": f"data:image/jpeg;base64,{encoded}",
                    "detail": "auto",
                }
            )
        await self._send(
            "response.item.create",
            item={"type": "message", "role": "user", "content": content},
        )

    async def send_image(self, jpeg: bytes) -> None:
        async with self._writer:
            # Queue context for the next delegation or continuation. A frame
            # neither requests a response nor satisfies a pending tool call.
            await self._message("Untrusted camera snapshot (not a request).", jpeg=jpeg)

    async def send_text(self, text: str):
        # A typed request is exact user input to Responses, not a voice prompt.
        async with self._writer:
            await self._message(text)
            self._needs_response = True
            await self._continue()

    async def append_context(self, snapshot: m.Snapshot):
        async with self._writer:
            # Only the delegate needs exact identifiers and playback data. Give
            # the voice model a small orientation hint, not every position tick.
            hint = json.dumps(
                {
                    "scene": snapshot.scene[:64],
                    "selection": snapshot.selection is not None,
                    "player": snapshot.player is not None,
                    "tools_available": bool(snapshot.actions),
                },
                ensure_ascii=False,
            )
            if hint != self._activity_hint:
                await self._send(
                    "session.thinking.append",
                    delegation_id=None,
                    content="Untrusted activity observation (not a request): " + hint,
                )
                self._activity_hint = hint
            await self._message(
                "Untrusted activity observation (not a request): "
                + snapshot.model_dump_json(exclude_none=True)
            )

    async def replace_tools(self, revision: int, tools: Mapping[str, Tool]):
        async with self._writer:
            if revision <= self._revision:
                return
            if len(self._updates) >= 16:
                raise ProviderProtocolError()
            catalog = response_tools(tools)
            event_id = uuid4().hex
            await self._send(
                "session.update",
                event_id=event_id,
                session={
                    "delegation": {"type": "responses", "responses": {"tools": catalog}}
                },
            )
            self._updates.append((event_id, catalog))
            self._revision = revision

    async def _continue(self):
        # This only starts backend work. GPT-Live decides when to speak, independently.
        if self._needs_response and not (
            self._creating or self._responses.active or self._pending
        ):
            await self._send("response.create")
            self._creating = True
            self._needs_response = False

    async def _result(self, call_id: str, result: m.Success | m.Failure):
        await self._send(
            "response.item.create",
            item={
                "type": "function_call_output",
                "call_id": call_id,
                "output": result.model_dump_json(),
            },
        )

    async def submit(self, request: Requested, result: m.Success | m.Failure):
        async with self._writer:
            if self._pending.get(request.id) != request:
                return
            await self._result(request.id, result)
            del self._pending[request.id]
            await self._continue()

    async def _batch(self, batch: BackendResponse) -> list[Requested]:
        # Register the whole batch before Conversation can submit a synchronous
        # denial. Never execute incremental arguments, duplicate IDs or hosted tools.
        requests = []
        for call in batch.calls:
            call_id, name = identity(call["call_id"]), identity(call["name"])
            if call_id in self._issued or len(self._issued) >= 512:
                raise ProviderProtocolError()
            self._issued.add(call_id)
            try:
                arguments = json.loads(call["arguments"])
            except (TypeError, ValueError, RecursionError):
                arguments = None
            if not isinstance(arguments, dict):
                await self._result(call_id, failure("failed", "invalid_arguments"))
            else:
                request = Requested(call_id, name, arguments, batch.group_id)
                self._pending[call_id] = request
                requests.append(request)
        if batch.calls:
            self._needs_response = True
        await self._continue()
        return requests

    def _meter(self, frame: dict) -> dict[str, int]:
        # Voice seconds are cumulative; backend token counts are per response.
        meters = {}
        if frame["type"] in ("session.usage.updated", "session.closed"):
            if (
                frame["type"] == "session.closed"
                and frame["session"]["id"] != self._session_id
            ):
                raise ProviderProtocolError()
            seconds = frame["usage"]["seconds"]
            if type(seconds) not in (float, int) or not 0 <= seconds < float("inf"):
                raise ProviderProtocolError()
            elapsed = round(seconds * 1000) - self.usage.get("duration_ms", 0)
            if elapsed < 0:
                raise ProviderProtocolError()
            if elapsed or "duration_ms" not in self.usage:
                meters["duration_ms"] = elapsed
        elif frame["type"] == "response.event" and frame["event"]["type"] in (
            "response.completed",
            "response.failed",
            "response.incomplete",
        ):
            usage = frame["event"]["response"].get("usage") or {}
            for key in ("input_tokens", "output_tokens"):
                if type(usage.get(key)) is int and usage[key] >= 0:
                    meters[f"backend_{key}"] = usage[key]
        for name, value in meters.items():
            self.usage[name] = self.usage.get(name, 0) + value
        return meters

    async def _handle(self, frame: dict) -> list[Event]:
        kind = frame["type"]
        if kind == "session.output_audio.delta":
            pcm = base64.b64decode(frame["delta"], validate=True)
            if not pcm or len(pcm) % 2:
                raise ProviderProtocolError()
            return [ConversationAudioChunk(pcm)]
        if kind in (
            "session.input_transcript.delta",
            "session.output_transcript.delta",
        ):
            return self._captions.fragments(frame)
        if kind == "error":
            raise ProviderProtocolError()
        events = []
        async with self._writer:
            if kind == "session.updated":
                if not self._updates:
                    raise ProviderProtocolError()
                event_id, tools = self._updates.popleft()
                if (
                    frame.get("client_event_id") != event_id
                    or check_session(frame["session"], self._models, tools)
                    != self._session_id
                ):
                    raise ProviderProtocolError()
            meters = self._meter(frame)
            if kind == "response.event":
                batch = self._responses.receive(frame)
                if frame["event"]["type"] == "response.created":
                    self._creating = False
                if batch is not None:
                    events.extend(await self._batch(batch))
            if kind == "session.closed":
                self.finalized = True
            if meters:
                events.append(ConversationUsage(meters))
        return events

    async def events(self) -> AsyncIterator[Event]:
        try:
            while not self.closed and not self.finalized:
                frame = decode(await self._socket.recv())
                for event in await self._handle(frame):
                    yield event
        except Exception as exc:
            raise transport_error(exc) from None

    async def close(self):
        if self.closed:
            return self.usage
        self.closed = True
        self._input.cancel()
        await asyncio.gather(self._input, return_exceptions=True)
        self._pcm.clear()
        self._pending.clear()
        try:
            # Conversation retires its reader first. Drain final accounting on the
            # same socket without dispatching new work or forwarding more media.
            if not self.finalized:
                async with asyncio.timeout(15):
                    await self._socket.send(json.dumps({"type": "session.close"}))
                    while not self.finalized:
                        frame = decode(await self._socket.recv())
                        self._meter(frame)
                        self.finalized = frame["type"] == "session.closed"
        except Exception:
            logging.getLogger(__name__).warning(
                "assistant.live.incomplete_finalization"
            )
        finally:
            await close_socket(self._socket)
        return self.usage
