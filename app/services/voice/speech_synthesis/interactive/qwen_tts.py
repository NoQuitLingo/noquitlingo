"""Alibaba Qwen-TTS Realtime adapter for interactive synthesis."""

import asyncio
import base64
import json
import ssl
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import suppress
from typing import Any, Protocol
from urllib.parse import urlencode

from websockets.asyncio.client import connect as connect_websocket

from app.services.voice.shared.audio import (
    InvalidPCM16ChunkError,
    PCM16ChunkNormalizer,
)
from app.services.voice.shared.errors import (
    ProviderAuthError,
    ProviderOutputError,
    ProviderProtocolError,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    VoiceError,
)

from .models import (
    CancellationSignal,
    InteractiveTTSProviderSettings,
    InteractiveTTSUtterance,
    ProviderSessionMetadata,
    QwenRegion,
    QwenTTSRealtimeSettings,
)

QWEN_REALTIME_ENDPOINTS = {
    QwenRegion.CHINA: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
    QwenRegion.INTERNATIONAL: "wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime",
}
QWEN_MAX_EVENT_BYTES = 2 * 1024 * 1024
QWEN_MAX_AUDIO_DELTA_BYTES = 512 * 1024


class ProviderWebSocket(Protocol):
    close_code: int | None

    async def send(self, message: str | bytes) -> None: ...

    async def recv(self) -> str | bytes: ...

    async def close(self, code: int = 1000, reason: str = "") -> None: ...


ConnectFactory = Callable[..., Awaitable[ProviderWebSocket]]


async def _default_connect(url: str, **kwargs: Any) -> ProviderWebSocket:
    return await connect_websocket(url, **kwargs)


def build_qwen_session_update(settings: QwenTTSRealtimeSettings) -> dict[str, object]:
    session: dict[str, object] = {
        "mode": "server_commit",
        "voice": settings.voice,
        "response_format": "pcm",
        "sample_rate": 24_000,
        "optimize_instructions": settings.optimize_instructions,
    }
    if settings.instructions:
        session["instructions"] = settings.instructions
    return {
        "event_id": _event_id(),
        "type": "session.update",
        "session": session,
    }


def build_qwen_text_append(text: str) -> dict[str, str]:
    return {
        "event_id": _event_id(),
        "type": "input_text_buffer.append",
        "text": text,
    }


def build_qwen_session_finish() -> dict[str, str]:
    return {"event_id": _event_id(), "type": "session.finish"}


def _event_id() -> str:
    return f"event_{uuid.uuid4().hex}"


class QwenTTSRealtimeAdapter:
    provider_id = "qwen_tts_realtime"

    def __init__(
        self,
        *,
        api_key: str,
        proxy_url: str = "",
        verify_ssl: bool = True,
        connect_factory: ConnectFactory = _default_connect,
        open_timeout_seconds: float = 10.0,
        close_timeout_seconds: float = 2.0,
    ) -> None:
        self._api_key = api_key.strip()
        self._proxy_url = proxy_url.strip()
        self._verify_ssl = verify_ssl
        self._connect_factory = connect_factory
        self._open_timeout_seconds = open_timeout_seconds
        self._close_timeout_seconds = close_timeout_seconds

    async def open(
        self,
        settings: InteractiveTTSProviderSettings,
        metadata: ProviderSessionMetadata,
    ) -> "QwenTTSRealtimeProviderSession":
        if not isinstance(settings, QwenTTSRealtimeSettings):
            raise ProviderProtocolError("Qwen adapter received incompatible settings")
        if not self._api_key:
            raise ProviderAuthError("Qwen API key is not configured")
        return QwenTTSRealtimeProviderSession(
            api_key=self._api_key,
            settings=settings,
            metadata=metadata,
            proxy_url=self._proxy_url,
            verify_ssl=self._verify_ssl,
            connect_factory=self._connect_factory,
            open_timeout_seconds=self._open_timeout_seconds,
            close_timeout_seconds=self._close_timeout_seconds,
        )


class QwenTTSRealtimeProviderSession:
    """One logical NoQuitLingo session; each utterance owns one Qwen connection."""

    def __init__(
        self,
        *,
        api_key: str,
        settings: QwenTTSRealtimeSettings,
        metadata: ProviderSessionMetadata,
        proxy_url: str,
        verify_ssl: bool,
        connect_factory: ConnectFactory,
        open_timeout_seconds: float,
        close_timeout_seconds: float,
    ) -> None:
        self._api_key = api_key
        self._settings = settings
        self._metadata = metadata
        self._proxy_url = proxy_url
        self._verify_ssl = verify_ssl
        self._connect_factory = connect_factory
        self._open_timeout_seconds = open_timeout_seconds
        self._close_timeout_seconds = close_timeout_seconds
        self._utterance_lock = asyncio.Lock()
        self._active_socket: ProviderWebSocket | None = None
        self._closed = False

    def stream_utterance(
        self,
        request: InteractiveTTSUtterance,
        text_chunks: AsyncIterator[str],
        cancellation: CancellationSignal,
    ) -> AsyncIterator[bytes]:
        return self._stream_utterance(request, text_chunks, cancellation)

    async def _stream_utterance(
        self,
        request: InteractiveTTSUtterance,
        text_chunks: AsyncIterator[str],
        cancellation: CancellationSignal,
    ) -> AsyncIterator[bytes]:
        _ = request
        async with self._utterance_lock:
            if self._closed:
                raise ProviderUnavailableError("Qwen logical session is closed")

            websocket: ProviderWebSocket | None = None
            sender: asyncio.Task[None] | None = None
            receiver: asyncio.Task[str | bytes] | None = None
            cancellation_waiter: asyncio.Task[bool] | None = None
            normalizer = PCM16ChunkNormalizer()
            clean_terminal = False
            try:
                websocket = await self._connect()
                self._active_socket = websocket
                created = await self._receive_json(websocket)
                self._raise_for_error_event(created)
                if created.get("type") != "session.created":
                    raise ProviderProtocolError("Qwen session.created was not received")

                await websocket.send(
                    json.dumps(build_qwen_session_update(self._settings))
                )
                updated = await self._receive_json(websocket)
                self._raise_for_error_event(updated)
                if updated.get("type") != "session.updated":
                    raise ProviderProtocolError("Qwen session.updated was not received")

                sender = asyncio.create_task(
                    self._send_text(websocket, text_chunks, cancellation),
                    name="qwen-interactive-tts-sender",
                )
                receiver = asyncio.create_task(websocket.recv())
                cancellation_waiter = asyncio.create_task(cancellation.event.wait())

                while True:
                    waiters: set[asyncio.Task[Any]] = {receiver}
                    if sender is not None:
                        waiters.add(sender)
                    if cancellation_waiter is not None:
                        waiters.add(cancellation_waiter)
                    done, _pending = await asyncio.wait(
                        waiters,
                        return_when=asyncio.FIRST_COMPLETED,
                    )

                    if cancellation_waiter is not None and cancellation_waiter in done:
                        if sender is not None:
                            sender.cancel()
                            await _await_cancelled(sender)
                            sender = None
                        await self._close_socket(websocket)
                        self._active_socket = None
                        return

                    if sender is not None and sender in done:
                        await sender
                        sender = None

                    if receiver in done:
                        message = receiver.result()
                        if isinstance(message, bytes):
                            raise ProviderProtocolError(
                                "Qwen returned an unexpected binary event"
                            )
                        event = _parse_json_event(message)
                        self._raise_for_error_event(event)
                        event_type = event.get("type")
                        if event_type == "response.audio.delta":
                            if cancellation.is_cancelled:
                                receiver = asyncio.create_task(websocket.recv())
                                continue
                            audio = _decode_qwen_audio_delta(event)
                            aligned = normalizer.feed(audio)
                            if aligned:
                                yield aligned
                        elif event_type == "session.finished":
                            clean_terminal = True
                            normalizer.finish()
                            break
                        receiver = asyncio.create_task(websocket.recv())

                if sender is not None:
                    await sender
            except asyncio.CancelledError:
                raise
            except VoiceError:
                raise
            except InvalidPCM16ChunkError as exc:
                raise ProviderOutputError(str(exc)) from exc
            except TimeoutError as exc:
                raise ProviderTimeoutError("Qwen realtime operation timed out") from exc
            except Exception as exc:
                if cancellation.is_cancelled:
                    return
                raise _map_transport_error(exc, provider="Qwen") from exc
            finally:
                await _cancel_tasks(sender, receiver, cancellation_waiter)
                if websocket is not None:
                    await self._close_socket(websocket)
                if self._active_socket is websocket:
                    self._active_socket = None
                if not clean_terminal and not cancellation.is_cancelled:
                    # One upstream stream belongs to one utterance, so closing it is
                    # the deterministic non-reuse boundary after uncertainty.
                    self._active_socket = None

    async def _send_text(
        self,
        websocket: ProviderWebSocket,
        text_chunks: AsyncIterator[str],
        cancellation: CancellationSignal,
    ) -> None:
        async for text in text_chunks:
            if cancellation.is_cancelled:
                return
            await websocket.send(json.dumps(build_qwen_text_append(text)))
        if not cancellation.is_cancelled:
            await websocket.send(json.dumps(build_qwen_session_finish()))

    async def _connect(self) -> ProviderWebSocket:
        endpoint = QWEN_REALTIME_ENDPOINTS[self._settings.region]
        url = f"{endpoint}?{urlencode({'model': self._settings.model})}"
        headers = {"Authorization": f"Bearer {self._api_key}"}
        if self._settings.workspace_id:
            headers["X-DashScope-WorkSpace"] = self._settings.workspace_id
        options: dict[str, object] = {
            "additional_headers": headers,
            "open_timeout": self._open_timeout_seconds,
            "close_timeout": self._close_timeout_seconds,
            "max_size": QWEN_MAX_EVENT_BYTES,
            "max_queue": 16,
            "proxy": self._proxy_url or True,
        }
        if not self._verify_ssl:
            options["ssl"] = ssl._create_unverified_context()
        try:
            return await self._connect_factory(url, **options)
        except Exception as exc:
            raise _map_transport_error(exc, provider="Qwen") from exc

    async def _receive_json(self, websocket: ProviderWebSocket) -> dict[str, object]:
        try:
            async with asyncio.timeout(self._open_timeout_seconds):
                message = await websocket.recv()
        except TimeoutError as exc:
            raise ProviderTimeoutError("Qwen handshake timed out") from exc
        if not isinstance(message, str):
            raise ProviderProtocolError("Qwen handshake event was not JSON")
        return _parse_json_event(message)

    @staticmethod
    def _raise_for_error_event(event: dict[str, object]) -> None:
        if event.get("type") != "error":
            return
        raise _map_provider_event_error(event, provider="Qwen")

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        websocket = self._active_socket
        self._active_socket = None
        if websocket is not None:
            await self._close_socket(websocket)

    async def _close_socket(self, websocket: ProviderWebSocket) -> None:
        with suppress(Exception):
            async with asyncio.timeout(self._close_timeout_seconds):
                await websocket.close(code=1000, reason="")


def _parse_json_event(message: str) -> dict[str, object]:
    if len(message.encode("utf-8")) > QWEN_MAX_EVENT_BYTES:
        raise ProviderProtocolError("Qwen event exceeded its size limit")
    try:
        event = json.loads(message)
    except json.JSONDecodeError as exc:
        raise ProviderProtocolError("Qwen event was not valid JSON") from exc
    if not isinstance(event, dict) or not isinstance(event.get("type"), str):
        raise ProviderProtocolError("Qwen event shape was invalid")
    return event


def _decode_qwen_audio_delta(event: dict[str, object]) -> bytes:
    delta = event.get("delta")
    if not isinstance(delta, str) or not delta:
        raise ProviderOutputError("Qwen audio delta was missing")
    if len(delta) > (QWEN_MAX_AUDIO_DELTA_BYTES * 4 // 3) + 8:
        raise ProviderOutputError("Qwen audio delta exceeded its size limit")
    try:
        audio = base64.b64decode(delta, validate=True)
    except Exception as exc:
        raise ProviderOutputError("Qwen audio delta was not valid Base64") from exc
    if len(audio) > QWEN_MAX_AUDIO_DELTA_BYTES:
        raise ProviderOutputError("Qwen decoded audio exceeded its size limit")
    return audio


def _map_provider_event_error(
    event: dict[str, object],
    *,
    provider: str,
) -> VoiceError:
    error = event.get("error")
    details = error if isinstance(error, dict) else event
    code = str(details.get("code") or "").lower()
    internal = f"{provider} provider error code={code or 'unknown'}"
    if any(token in code for token in ("auth", "api_key", "permission", "forbidden")):
        return ProviderAuthError(internal)
    if any(token in code for token in ("rate", "quota", "throttl")):
        return ProviderRateLimitedError(internal)
    if "timeout" in code:
        return ProviderTimeoutError(internal)
    if any(token in code for token in ("unavailable", "overloaded", "capacity")):
        return ProviderUnavailableError(internal)
    return ProviderProtocolError(internal)


def _map_transport_error(exc: Exception, *, provider: str) -> VoiceError:
    if isinstance(exc, VoiceError):
        return exc
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return ProviderTimeoutError(f"{provider} transport timed out")
    status = getattr(getattr(exc, "response", None), "status_code", None)
    status = status or getattr(exc, "status_code", None)
    if status in {401, 403}:
        return ProviderAuthError(f"{provider} handshake was rejected")
    if status == 429:
        return ProviderRateLimitedError(f"{provider} handshake was rate limited")
    return ProviderUnavailableError(
        f"{provider} transport failed with {type(exc).__name__}"
    )


async def _await_cancelled(task: asyncio.Task[Any]) -> None:
    with suppress(asyncio.CancelledError, Exception):
        await task


async def _cancel_tasks(*tasks: asyncio.Task[Any] | None) -> None:
    active = [task for task in tasks if task is not None and not task.done()]
    for task in active:
        task.cancel()
    for task in active:
        await _await_cancelled(task)
