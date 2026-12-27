"""Deepgram Flux adapter for incremental-text interactive synthesis."""

import asyncio
import json
import ssl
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
    DeepgramFluxTTSSettings,
    InteractiveTTSProviderSettings,
    InteractiveTTSUtterance,
    ProviderSessionMetadata,
)

DEEPGRAM_FLUX_ENDPOINT = "wss://api.deepgram.com/v2/speak"
DEEPGRAM_MAX_EVENT_BYTES = 2 * 1024 * 1024
DEEPGRAM_MAX_AUDIO_CHUNK_BYTES = 512 * 1024


class ProviderWebSocket(Protocol):
    close_code: int | None

    async def send(self, message: str | bytes) -> None: ...

    async def recv(self) -> str | bytes: ...

    async def close(self, code: int = 1000, reason: str = "") -> None: ...


ConnectFactory = Callable[..., Awaitable[ProviderWebSocket]]


async def _default_connect(url: str, **kwargs: Any) -> ProviderWebSocket:
    return await connect_websocket(url, **kwargs)


def build_deepgram_speak(text: str) -> dict[str, str]:
    return {"type": "Speak", "text": text}


def build_deepgram_flush() -> dict[str, str]:
    return {"type": "Flush"}


def build_deepgram_interrupt() -> dict[str, str]:
    return {"type": "Interrupt"}


def build_deepgram_close() -> dict[str, str]:
    return {"type": "Close"}


class DeepgramFluxTTSAdapter:
    provider_id = "deepgram_flux"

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
    ) -> "DeepgramFluxTTSProviderSession":
        if not isinstance(settings, DeepgramFluxTTSSettings):
            raise ProviderProtocolError(
                "Deepgram Flux adapter received incompatible settings"
            )
        if not self._api_key:
            raise ProviderAuthError("Deepgram API key is not configured")
        return DeepgramFluxTTSProviderSession(
            api_key=self._api_key,
            settings=settings,
            metadata=metadata,
            proxy_url=self._proxy_url,
            verify_ssl=self._verify_ssl,
            connect_factory=self._connect_factory,
            open_timeout_seconds=self._open_timeout_seconds,
            close_timeout_seconds=self._close_timeout_seconds,
        )


class DeepgramFluxTTSProviderSession:
    """A reusable Deepgram socket with one active NoQuitLingo utterance."""

    def __init__(
        self,
        *,
        api_key: str,
        settings: DeepgramFluxTTSSettings,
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
        self._socket: ProviderWebSocket | None = None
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
                raise ProviderUnavailableError("Deepgram logical session is closed")

            websocket = await self._ensure_connected()
            sender: asyncio.Task[None] | None = asyncio.create_task(
                self._send_text(websocket, text_chunks, cancellation),
                name="deepgram-flux-tts-sender",
            )
            receiver: asyncio.Task[str | bytes] | None = asyncio.create_task(
                websocket.recv()
            )
            cancellation_waiter: asyncio.Task[bool] | None = asyncio.create_task(
                cancellation.event.wait()
            )
            normalizer = PCM16ChunkNormalizer()
            clean_terminal = False
            received_audio = False
            try:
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
                        cancellation_waiter = None
                        if sender is not None:
                            sender.cancel()
                            await _await_cancelled(sender)
                            sender = None
                        if not received_audio:
                            # Flux can buffer a partial turn without producing audio. Its
                            # Interrupt is ignored in that state, so discard the socket.
                            break
                        await websocket.send(json.dumps(build_deepgram_interrupt()))

                    if sender is not None and sender in done:
                        await sender
                        sender = None

                    if receiver in done:
                        message = receiver.result()
                        if isinstance(message, bytes):
                            if len(message) > DEEPGRAM_MAX_AUDIO_CHUNK_BYTES:
                                raise ProviderOutputError(
                                    "Deepgram audio chunk exceeded its size limit"
                                )
                            received_audio = received_audio or bool(message)
                            if not cancellation.is_cancelled:
                                aligned = normalizer.feed(message)
                                if aligned:
                                    yield aligned
                        else:
                            event = _parse_json_event(message)
                            _raise_for_error_event(event)
                            if _is_turn_terminal(event):
                                clean_terminal = True
                                if not cancellation.is_cancelled:
                                    normalizer.finish()
                                break
                        receiver = asyncio.create_task(websocket.recv())

                if sender is not None:
                    await sender
            except asyncio.CancelledError:
                raise
            except VoiceError:
                await self._discard_connection(websocket)
                raise
            except InvalidPCM16ChunkError as exc:
                await self._discard_connection(websocket)
                raise ProviderOutputError(str(exc)) from exc
            except TimeoutError as exc:
                await self._discard_connection(websocket)
                raise ProviderTimeoutError("Deepgram Flux operation timed out") from exc
            except Exception as exc:
                await self._discard_connection(websocket)
                if cancellation.is_cancelled:
                    return
                raise _map_transport_error(exc, provider="Deepgram") from exc
            finally:
                await _cancel_tasks(sender, receiver, cancellation_waiter)
                if not clean_terminal:
                    await self._discard_connection(websocket)

    async def _send_text(
        self,
        websocket: ProviderWebSocket,
        text_chunks: AsyncIterator[str],
        cancellation: CancellationSignal,
    ) -> None:
        async for text in text_chunks:
            if cancellation.is_cancelled:
                return
            await websocket.send(json.dumps(build_deepgram_speak(text)))
        if not cancellation.is_cancelled:
            await websocket.send(json.dumps(build_deepgram_flush()))

    async def _ensure_connected(self) -> ProviderWebSocket:
        websocket = self._socket
        if websocket is not None and getattr(websocket, "close_code", None) is None:
            return websocket

        query = urlencode(
            {
                "model": self._settings.model,
                "encoding": "linear16",
                "sample_rate": self._settings.sample_rate_hz,
                "speed": self._settings.speed,
                "expressivity": self._settings.expressivity,
            }
        )
        url = f"{DEEPGRAM_FLUX_ENDPOINT}?{query}"
        options: dict[str, object] = {
            "additional_headers": {
                "Authorization": f"Token {self._api_key}",
            },
            "open_timeout": self._open_timeout_seconds,
            "close_timeout": self._close_timeout_seconds,
            "max_size": DEEPGRAM_MAX_EVENT_BYTES,
            "max_queue": 16,
            "proxy": self._proxy_url or True,
        }
        if not self._verify_ssl:
            options["ssl"] = ssl._create_unverified_context()
        try:
            websocket = await self._connect_factory(url, **options)
            self._socket = websocket
            async with asyncio.timeout(self._open_timeout_seconds):
                message = await websocket.recv()
            if not isinstance(message, str):
                raise ProviderProtocolError(
                    "Deepgram connection acknowledgement was not JSON"
                )
            event = _parse_json_event(message)
            _raise_for_error_event(event)
            if event.get("type") not in {"Connected", "Open"}:
                raise ProviderProtocolError(
                    "Deepgram connection acknowledgement was not received"
                )
            return websocket
        except Exception as exc:
            if websocket is not None:
                await self._discard_connection(websocket)
            raise _map_transport_error(exc, provider="Deepgram") from exc

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        websocket = self._socket
        self._socket = None
        if websocket is None:
            return
        with suppress(Exception):
            await websocket.send(json.dumps(build_deepgram_close()))
        await self._close_socket(websocket)

    async def _discard_connection(self, websocket: ProviderWebSocket) -> None:
        if self._socket is websocket:
            self._socket = None
        await self._close_socket(websocket)

    async def _close_socket(self, websocket: ProviderWebSocket) -> None:
        with suppress(Exception):
            async with asyncio.timeout(self._close_timeout_seconds):
                await websocket.close(code=1000, reason="")


def _parse_json_event(message: str) -> dict[str, object]:
    if len(message.encode("utf-8")) > DEEPGRAM_MAX_EVENT_BYTES:
        raise ProviderProtocolError("Deepgram event exceeded its size limit")
    try:
        event = json.loads(message)
    except json.JSONDecodeError as exc:
        raise ProviderProtocolError("Deepgram event was not valid JSON") from exc
    if not isinstance(event, dict) or not isinstance(event.get("type"), str):
        raise ProviderProtocolError("Deepgram event shape was invalid")
    return event


def _raise_for_error_event(event: dict[str, object]) -> None:
    event_type = str(event.get("type") or "")
    if event_type.lower() != "error":
        return
    raise _map_provider_event_error(event, provider="Deepgram")


def _is_turn_terminal(event: dict[str, object]) -> bool:
    event_type = str(event.get("type") or "").lower().replace("_", "").replace("-", "")
    # Flushed only acknowledges buffer flush. Deepgram may still send audio until
    # SpeechMetadata. Interrupted turns end with SpeechInterrupted instead.
    return event_type in {"speechmetadata", "speechinterrupted"}


def _map_provider_event_error(
    event: dict[str, object],
    *,
    provider: str,
) -> VoiceError:
    code = str(event.get("code") or event.get("error_code") or "").lower()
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
    if status in {400, 404, 422}:
        return ProviderProtocolError(f"{provider} handshake configuration was rejected")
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
