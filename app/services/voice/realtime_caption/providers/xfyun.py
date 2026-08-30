"""Xfyun RTASR realtime caption adapter."""

import asyncio
import base64
import datetime
import hashlib
import hmac
import json
import re
import uuid
from contextlib import suppress
from typing import Any
from urllib.parse import quote, urlparse

from websockets.asyncio.client import connect as connect_websocket

from app.services.voice.shared.errors import (
    ProviderProtocolError,
    ProviderUnavailableError,
)
from app.services.voice.shared.profiles import ProviderSessionMetadata

from ..models import (
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionTranscriptSnapshot,
    XfyunCaptionSettings,
)
from ._events import CaptionEventStream

FRAME_SIZE = 1280
FRAME_INTERVAL_SECONDS = 0.04
SESSION_ID_TIMEOUT_SECONDS = 1.0
PREVIOUS_TEXT_KEY = "__previous_text"
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9]+(?:'[A-Za-z0-9]+)?")


def _utc_time() -> str:
    beijing_tz = datetime.timezone(datetime.timedelta(hours=8))
    return datetime.datetime.now(beijing_tz).strftime("%Y-%m-%dT%H:%M:%S%z")


def _encode_query_params(params: dict[str, Any]) -> str:
    return "&".join(
        f"{quote(str(key), safe='')}={quote(str(value), safe='')}"
        for key, value in params.items()
    )


def build_auth_params(
    settings: XfyunCaptionSettings,
    *,
    uuid_value: str | None = None,
    utc_value: str | None = None,
) -> dict[str, str]:
    auth_params = {
        "accessKeyId": settings.access_key_id,
        "appId": settings.app_id,
        "uuid": uuid_value or uuid.uuid4().hex,
        "utc": utc_value or _utc_time(),
        "audio_encode": settings.audio_encoding,
        "lang": settings.language,
        "samplerate": str(settings.sample_rate_hz),
    }
    sorted_params = dict(
        sorted(
            (key, value)
            for key, value in auth_params.items()
            if value is not None and str(value).strip()
        )
    )
    base_string = _encode_query_params(sorted_params)
    signature = hmac.new(
        settings.access_key_secret.encode("utf-8"),
        base_string.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    sorted_params["signature"] = base64.b64encode(signature).decode("utf-8")
    return sorted_params


def build_ws_url(
    settings: XfyunCaptionSettings,
    *,
    uuid_value: str | None = None,
    utc_value: str | None = None,
) -> str:
    parsed = urlparse(settings.upstream_url)
    if parsed.scheme not in {"ws", "wss"} or not parsed.netloc:
        raise ProviderProtocolError("Xfyun RTASR upstream URL was invalid")
    params = build_auth_params(
        settings,
        uuid_value=uuid_value,
        utc_value=utc_value,
    )
    separator = "&" if "?" in settings.upstream_url else "?"
    return f"{settings.upstream_url}{separator}{_encode_query_params(params)}"


def build_end_message(session_id: str | None = None) -> str:
    payload: dict[str, Any] = {"end": True}
    if session_id:
        payload["sessionId"] = session_id
    return json.dumps(payload)


def extract_session_id(payload: dict[str, Any]) -> str | None:
    data = payload.get("data")
    if isinstance(data, dict):
        session_id = data.get("sessionId") or data.get("session_id")
        if isinstance(session_id, str) and session_id:
            return session_id
    sid = payload.get("sid")
    return sid if isinstance(sid, str) and sid else None


def extract_text(payload: dict[str, Any]) -> str:
    data = payload.get("data")
    if not isinstance(data, dict):
        return ""
    cn = data.get("cn")
    if not isinstance(cn, dict):
        return ""
    st = cn.get("st")
    if not isinstance(st, dict):
        return ""
    rt_items = st.get("rt")
    if not isinstance(rt_items, list):
        return ""
    words: list[str] = []
    for rt_item in rt_items:
        if not isinstance(rt_item, dict):
            continue
        ws_items = rt_item.get("ws")
        if not isinstance(ws_items, list):
            continue
        for ws_item in ws_items:
            if not isinstance(ws_item, dict):
                continue
            cw_items = ws_item.get("cw")
            if not isinstance(cw_items, list):
                continue
            for cw_item in cw_items:
                if not isinstance(cw_item, dict):
                    continue
                word = cw_item.get("w")
                if isinstance(word, str):
                    words.append(word)
    return "".join(words)


def _tokenize(text: str) -> list[tuple[str, int, int]]:
    return [
        (match.group(0).lower(), match.start(), match.end())
        for match in TOKEN_PATTERN.finditer(text)
    ]


def _find_token_tail_delta(previous_text: str, text: str) -> str | None:
    previous_tokens = _tokenize(previous_text)
    next_tokens = _tokenize(text)
    if not previous_tokens or not next_tokens:
        return None
    max_tail_length = min(len(previous_tokens), len(next_tokens), 12)
    min_tail_length = 1 if len(previous_tokens) <= 2 else 2
    for tail_length in range(max_tail_length, min_tail_length - 1, -1):
        tail = [token for token, _, _ in previous_tokens[-tail_length:]]
        for start in range(len(next_tokens) - tail_length, -1, -1):
            candidate = [
                token for token, _, _ in next_tokens[start : start + tail_length]
            ]
            if candidate != tail:
                continue
            end_index = start + tail_length - 1
            if end_index == len(next_tokens) - 1:
                return ""
            return text[next_tokens[end_index][2] :]

    common_prefix = 0
    limit = min(len(previous_tokens), len(next_tokens))
    while (
        common_prefix < limit
        and previous_tokens[common_prefix][0] == next_tokens[common_prefix][0]
    ):
        common_prefix += 1
    if common_prefix == len(previous_tokens):
        return text[next_tokens[common_prefix - 1][2] :] if common_prefix else text
    if common_prefix >= 3 and common_prefix / limit >= 0.5:
        return text[next_tokens[common_prefix - 1][2] :]
    return None


def extract_incremental_delta(previous_text: str, text: str) -> str:
    if not previous_text:
        return text
    if text.startswith(previous_text):
        return text[len(previous_text) :]
    tail_delta = _find_token_tail_delta(previous_text, text)
    if tail_delta is not None:
        return tail_delta
    return text


def extract_delta(
    payload: dict[str, Any], transcript_state: dict[str, str]
) -> tuple[str, bool]:
    data = payload.get("data")
    if not isinstance(data, dict):
        return "", False
    text = extract_text(payload)
    previous_text = transcript_state.get(PREVIOUS_TEXT_KEY, "")
    delta = extract_incremental_delta(previous_text, text)
    if text:
        transcript_state[PREVIOUS_TEXT_KEY] = text
    return delta, data.get("ls") is True


def extract_error(payload: dict[str, Any]) -> bool:
    data = payload.get("data")
    data_dict = data if isinstance(data, dict) else {}
    return bool(
        payload.get("msg_type") == "error"
        or payload.get("action") == "error"
        or (payload.get("res_type") == "frc" and data_dict.get("normal") is False)
    )


class XfyunPcmFrameSender:
    def __init__(
        self,
        upstream: Any,
        *,
        frame_size: int = FRAME_SIZE,
        frame_interval_seconds: float = FRAME_INTERVAL_SECONDS,
        sleep=asyncio.sleep,
    ) -> None:
        self.upstream = upstream
        self.frame_size = frame_size
        self.frame_interval_seconds = frame_interval_seconds
        self.sleep = sleep
        self.buffer = bytearray()
        self.next_send_at: float | None = None

    async def append(self, audio: bytes) -> None:
        self.buffer.extend(audio)
        await self._flush(final=False)

    async def flush_final(self) -> None:
        await self._flush(final=True)

    async def _flush(self, *, final: bool) -> None:
        while len(self.buffer) >= self.frame_size or (final and self.buffer):
            frame_length = min(self.frame_size, len(self.buffer))
            frame = bytes(self.buffer[:frame_length])
            del self.buffer[:frame_length]
            await self._send_frame(frame)

    async def _send_frame(self, frame: bytes) -> None:
        if self.frame_interval_seconds > 0 and self.next_send_at is not None:
            now = asyncio.get_running_loop().time()
            if now < self.next_send_at:
                await self.sleep(self.next_send_at - now)
        await self.upstream.send(frame)
        if self.frame_interval_seconds > 0:
            self.next_send_at = (
                asyncio.get_running_loop().time() + self.frame_interval_seconds
            )


class XfyunRealtimeCaptionAdapter:
    provider_id = "xfyun_rtasr"

    def __init__(self, *, connect=connect_websocket) -> None:
        self._connect = connect

    async def open(
        self,
        settings: XfyunCaptionSettings,
        metadata: ProviderSessionMetadata,
    ) -> "XfyunRealtimeCaptionSession":
        del metadata
        if not isinstance(settings, XfyunCaptionSettings):
            raise ProviderProtocolError("Xfyun caption settings were invalid")
        try:
            upstream = await self._connect(
                build_ws_url(settings),
                max_size=None,
                proxy=settings.proxy,
            )
        except ProviderProtocolError:
            raise
        except Exception as exc:
            raise ProviderUnavailableError(
                "Xfyun realtime caption connection failed"
            ) from exc
        session = XfyunRealtimeCaptionSession(upstream=upstream)
        session.start()
        return session


class XfyunRealtimeCaptionSession:
    def __init__(self, *, upstream: Any) -> None:
        self._upstream = upstream
        self._sender = XfyunPcmFrameSender(upstream)
        self._events = CaptionEventStream()
        self._reader_task: asyncio.Task[None] | None = None
        self._session_id: str | None = None
        self._session_ready = asyncio.Event()
        self._finished = False
        self._closed = False
        self._transcript_state: dict[str, str] = {}
        self._aggregate_text = ""

    def start(self) -> None:
        self._reader_task = asyncio.create_task(
            self._read_upstream(),
            name="xfyun-caption-reader",
        )

    async def send_audio(self, pcm16_16khz_mono: bytes) -> None:
        if not self._finished:
            await self._sender.append(pcm16_16khz_mono)

    async def finish_input(self) -> None:
        if self._finished:
            return
        self._finished = True
        await self._sender.flush_final()
        if not self._session_ready.is_set():
            with suppress(TimeoutError):
                async with asyncio.timeout(SESSION_ID_TIMEOUT_SECONDS):
                    await self._session_ready.wait()
        await self._upstream.send(build_end_message(self._session_id))

    def events(self):
        return self._events.events()

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        reader = self._reader_task
        self._reader_task = None
        if reader is not None:
            reader.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await reader
        with suppress(Exception):
            await self._upstream.close()
        await self._events.end()

    async def _read_upstream(self) -> None:
        try:
            async for raw in self._upstream:
                if isinstance(raw, bytes):
                    continue
                try:
                    payload = json.loads(str(raw))
                except json.JSONDecodeError as exc:
                    raise ProviderProtocolError(
                        "Xfyun returned a non-JSON event"
                    ) from exc
                if not isinstance(payload, dict):
                    raise ProviderProtocolError(
                        "Xfyun returned an invalid event object"
                    )
                session_id = extract_session_id(payload)
                if session_id:
                    self._session_id = session_id
                    self._session_ready.set()
                if extract_error(payload):
                    raise ProviderProtocolError("Xfyun realtime task failed")
                if (
                    payload.get("msg_type") != "result"
                    or payload.get("res_type") != "asr"
                ):
                    continue
                delta, done = extract_delta(payload, self._transcript_state)
                if delta:
                    self._aggregate_text += delta
                    event = (
                        CaptionTranscriptFinal(self._aggregate_text)
                        if done
                        else CaptionTranscriptSnapshot(self._aggregate_text)
                    )
                    await self._events.emit(event)
                if done:
                    await self._events.emit(CaptionProviderTerminal())
                    await self._events.end()
                    return
            raise ProviderProtocolError(
                "Xfyun event stream ended without a final result"
            )
        except asyncio.CancelledError:
            raise
        except ProviderProtocolError as exc:
            await self._events.fail(exc)
        except Exception:
            await self._events.fail(
                ProviderUnavailableError("Xfyun realtime caption stream failed")
            )
