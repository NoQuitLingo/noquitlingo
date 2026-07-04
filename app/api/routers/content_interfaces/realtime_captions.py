import asyncio
import base64
import datetime
import hashlib
import hmac
import json
import logging
import re
import uuid
from typing import Any
from urllib.parse import quote, urlparse

from fastapi import APIRouter, HTTPException, Query, WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState
from websockets.asyncio.client import connect as connect_websocket

from app.config import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/realtime-captions", tags=["realtime-captions"])

VOXTRAL_PROVIDER = "voxtral"
FUN_ASR_PROVIDER = "fun_asr"
XFYUN_RTASR_PROVIDER = "xfyun_rtasr"
FUN_ASR_REALTIME_WS_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference"
FUN_ASR_TASK_STARTED_TIMEOUT_SECONDS = 10.0
XFYUN_RTASR_FRAME_SIZE = 1280
XFYUN_RTASR_FRAME_INTERVAL_SECONDS = 0.04
XFYUN_RTASR_SESSION_ID_TIMEOUT_SECONDS = 1.0
XFYUN_RTASR_PREVIOUS_TEXT_KEY = "__previous_text"
XFYUN_RTASR_TOKEN_PATTERN = re.compile(r"[A-Za-z0-9]+(?:'[A-Za-z0-9]+)?")

PROVIDER_LABELS = {
    VOXTRAL_PROVIDER: "Voxtral Realtime",
    FUN_ASR_PROVIDER: "Fun-ASR Realtime",
    XFYUN_RTASR_PROVIDER: "Xfyun RTASR",
}


def _provider_id(value: str | None) -> str:
    normalized = (value or "").strip().lower().replace("-", "_")
    if normalized in {"funasr", "dashscope", "aliyun"}:
        return FUN_ASR_PROVIDER
    if normalized in {"xfyun", "iflytek", "xunfei", "rtasr", "iflytek_rtasr"}:
        return XFYUN_RTASR_PROVIDER
    return normalized


def has_xfyun_rtasr_credentials() -> bool:
    return all(
        value.strip()
        for value in (
            settings.XFYUN_RTASR_APP_ID,
            settings.XFYUN_RTASR_ACCESS_KEY_ID,
            settings.XFYUN_RTASR_ACCESS_KEY_SECRET,
        )
    )


def get_enabled_realtime_caption_providers() -> list[str]:
    providers: list[str] = []
    configured = settings.REALTIME_CAPTION_ENABLED_PROVIDERS
    if configured is None:
        configured = [VOXTRAL_PROVIDER]
    for provider in configured:
        provider_id = _provider_id(provider)
        if provider_id not in PROVIDER_LABELS or provider_id in providers:
            continue
        providers.append(provider_id)
    return providers


def normalize_realtime_provider(provider: str | None) -> str:
    provider_id = _provider_id(provider) or _provider_id(
        settings.REALTIME_CAPTION_PROVIDER
    )
    provider_id = provider_id or VOXTRAL_PROVIDER
    enabled = get_enabled_realtime_caption_providers()
    if provider_id not in enabled:
        raise HTTPException(
            status_code=400,
            detail=f"Realtime caption provider is not enabled: {provider_id}",
        )
    return provider_id


def get_realtime_caption_config() -> dict[str, Any]:
    providers: list[dict[str, str]] = []
    for provider in get_enabled_realtime_caption_providers():
        if provider == FUN_ASR_PROVIDER and not settings.DASHSCOPE_API_KEY.strip():
            continue
        if provider == XFYUN_RTASR_PROVIDER and not has_xfyun_rtasr_credentials():
            continue
        providers.append({"id": provider, "label": PROVIDER_LABELS[provider]})

    provider_ids = {provider["id"] for provider in providers}
    default_provider = (
        _provider_id(settings.REALTIME_CAPTION_PROVIDER) or VOXTRAL_PROVIDER
    )
    if default_provider not in provider_ids:
        default_provider = providers[0]["id"] if providers else ""

    return {
        "default_provider": default_provider,
        "providers": providers,
    }


@router.get("/config")
async def realtime_caption_config() -> dict[str, Any]:
    return get_realtime_caption_config()


def build_realtime_upstream_headers(api_key: str | None = None) -> dict[str, str]:
    token = (settings.REALTIME_CAPTION_API_KEY if api_key is None else api_key).strip()
    if not token:
        return {}
    return {"Authorization": f"Bearer {token}"}


def resolve_realtime_caption_proxy() -> str | bool | None:
    if not settings.REALTIME_CAPTION_USE_PROXY:
        return None
    return settings.PROXY_URL.strip() or True


def build_realtime_upstream_connect_options() -> dict[str, object]:
    headers = build_realtime_upstream_headers()
    return {
        "additional_headers": headers or None,
        "max_size": None,
        "proxy": resolve_realtime_caption_proxy(),
    }


def build_fun_asr_headers(api_key: str | None = None) -> dict[str, str]:
    token = (settings.DASHSCOPE_API_KEY if api_key is None else api_key).strip()
    if not token:
        return {}
    return {"Authorization": f"Bearer {token}"}


def build_fun_asr_connect_options() -> dict[str, object]:
    headers = build_fun_asr_headers()
    return {
        "additional_headers": headers or None,
        "max_size": None,
        "proxy": resolve_realtime_caption_proxy(),
    }


def build_xfyun_rtasr_connect_options() -> dict[str, object]:
    return {
        "max_size": None,
        "proxy": resolve_realtime_caption_proxy(),
    }


def _get_xfyun_rtasr_utc_time() -> str:
    beijing_tz = datetime.timezone(datetime.timedelta(hours=8))
    return datetime.datetime.now(beijing_tz).strftime("%Y-%m-%dT%H:%M:%S%z")


def _encode_xfyun_query_params(params: dict[str, Any]) -> str:
    return "&".join(
        f"{quote(str(key), safe='')}={quote(str(value), safe='')}"
        for key, value in params.items()
    )


def build_xfyun_rtasr_auth_params(
    *,
    uuid_value: str | None = None,
    utc_value: str | None = None,
) -> dict[str, str]:
    auth_params: dict[str, str] = {
        "accessKeyId": settings.XFYUN_RTASR_ACCESS_KEY_ID.strip(),
        "appId": settings.XFYUN_RTASR_APP_ID.strip(),
        "uuid": uuid_value or uuid.uuid4().hex,
        "utc": utc_value or _get_xfyun_rtasr_utc_time(),
        "audio_encode": settings.XFYUN_RTASR_AUDIO_ENCODE.strip(),
        "lang": settings.XFYUN_RTASR_LANG.strip(),
        "samplerate": str(settings.XFYUN_RTASR_SAMPLE_RATE),
    }
    sorted_params = dict(
        sorted(
            (key, value)
            for key, value in auth_params.items()
            if value is not None and str(value).strip()
        )
    )
    base_string = _encode_xfyun_query_params(sorted_params)
    signature = hmac.new(
        settings.XFYUN_RTASR_ACCESS_KEY_SECRET.strip().encode("utf-8"),
        base_string.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    sorted_params["signature"] = base64.b64encode(signature).decode("utf-8")
    return sorted_params


def build_xfyun_rtasr_ws_url(
    *,
    uuid_value: str | None = None,
    utc_value: str | None = None,
) -> str:
    base_url = settings.XFYUN_RTASR_WS_URL.strip()
    parsed = urlparse(base_url)
    if parsed.scheme not in {"ws", "wss"} or not parsed.netloc:
        raise HTTPException(
            status_code=400,
            detail="Xfyun RTASR upstream must be a ws:// or wss:// URL.",
        )
    params = build_xfyun_rtasr_auth_params(
        uuid_value=uuid_value,
        utc_value=utc_value,
    )
    separator = "&" if "?" in base_url else "?"
    return f"{base_url}{separator}{_encode_xfyun_query_params(params)}"


def resolve_realtime_upstream_url(upstream_url: str | None) -> str:
    candidate = (upstream_url or "").strip() or settings.REALTIME_CAPTION_DEFAULT_WS_URL
    parsed = urlparse(candidate)
    if parsed.scheme not in {"ws", "wss"} or not parsed.netloc:
        raise HTTPException(
            status_code=400,
            detail="Realtime caption upstream must be a ws:// or wss:// URL.",
        )
    return candidate


def build_fun_asr_run_task_message(task_id: str) -> str:
    return json.dumps(
        {
            "header": {
                "action": "run-task",
                "task_id": task_id,
                "streaming": "duplex",
            },
            "payload": {
                "task_group": "audio",
                "task": "asr",
                "function": "recognition",
                "model": settings.FUN_ASR_REALTIME_MODEL,
                "parameters": {
                    "format": settings.FUN_ASR_REALTIME_FORMAT,
                    "sample_rate": settings.FUN_ASR_REALTIME_SAMPLE_RATE,
                },
                "input": {},
            },
        }
    )


def build_fun_asr_finish_task_message(task_id: str) -> str:
    return json.dumps(
        {
            "header": {
                "action": "finish-task",
                "task_id": task_id,
                "streaming": "duplex",
            },
            "payload": {"input": {}},
        }
    )


def parse_app_realtime_message(raw: str) -> dict[str, Any] | None:
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return None
    return payload if isinstance(payload, dict) else None


def decode_app_audio_payload(payload: dict[str, Any]) -> bytes | None:
    if payload.get("type") != "input_audio_buffer.append":
        return None
    audio = payload.get("audio")
    if not isinstance(audio, str) or not audio:
        return None
    try:
        return base64.b64decode(audio, validate=True)
    except Exception:
        return None


def build_app_caption_delta(delta: str) -> str:
    return json.dumps({"type": "transcription.delta", "delta": delta})


def build_app_caption_done(text: str | None = None) -> str:
    payload: dict[str, Any] = {"type": "transcription.done"}
    if text is not None:
        payload["text"] = text
    return json.dumps(payload)


def build_app_caption_error(message: str, code: str | None = None) -> str:
    payload: dict[str, Any] = {"type": "error", "message": message}
    if code:
        payload["code"] = code
    return json.dumps(payload)


def extract_fun_asr_sentence_delta(
    sentence: dict[str, Any], previous_text: str
) -> tuple[str, str]:
    if sentence.get("heartbeat") is True:
        return "", previous_text

    text = str(sentence.get("text") or "")
    if not text:
        return "", previous_text

    delta = text[len(previous_text) :] if text.startswith(previous_text) else text
    next_text = "" if sentence.get("sentence_end") is True else text
    return delta, next_text


def build_xfyun_rtasr_end_message(session_id: str | None = None) -> str:
    payload: dict[str, Any] = {"end": True}
    if session_id:
        payload["sessionId"] = session_id
    return json.dumps(payload)


def extract_xfyun_rtasr_session_id(payload: dict[str, Any]) -> str | None:
    data = payload.get("data")
    if isinstance(data, dict):
        session_id = data.get("sessionId") or data.get("session_id")
        if isinstance(session_id, str) and session_id:
            return session_id
    sid = payload.get("sid")
    return sid if isinstance(sid, str) and sid else None


def extract_xfyun_rtasr_text(payload: dict[str, Any]) -> str:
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


def _tokenize_xfyun_text(text: str) -> list[tuple[str, int, int]]:
    return [
        (match.group(0).lower(), match.start(), match.end())
        for match in XFYUN_RTASR_TOKEN_PATTERN.finditer(text)
    ]


def _find_xfyun_token_tail_delta(previous_text: str, text: str) -> str | None:
    previous_tokens = _tokenize_xfyun_text(previous_text)
    next_tokens = _tokenize_xfyun_text(text)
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


def extract_xfyun_incremental_delta(previous_text: str, text: str) -> str:
    if not previous_text:
        return text
    if text.startswith(previous_text):
        return text[len(previous_text) :]

    tail_delta = _find_xfyun_token_tail_delta(previous_text, text)
    if tail_delta is not None:
        return tail_delta
    return text


def extract_xfyun_rtasr_delta(
    payload: dict[str, Any], transcript_state: dict[Any, str]
) -> tuple[str, bool]:
    data = payload.get("data")
    if not isinstance(data, dict):
        return "", False

    text = extract_xfyun_rtasr_text(payload)
    previous_text = transcript_state.get(XFYUN_RTASR_PREVIOUS_TEXT_KEY, "")
    delta = extract_xfyun_incremental_delta(previous_text, text)
    if text:
        transcript_state[XFYUN_RTASR_PREVIOUS_TEXT_KEY] = text
    return delta, data.get("ls") is True


def extract_xfyun_rtasr_error(payload: dict[str, Any]) -> tuple[str, str | None] | None:
    data = payload.get("data")
    data_dict = data if isinstance(data, dict) else {}
    is_error = (
        payload.get("msg_type") == "error"
        or payload.get("action") == "error"
        or (payload.get("res_type") == "frc" and data_dict.get("normal") is False)
    )
    if not is_error:
        return None

    code = payload.get("code") or data_dict.get("code")
    message = (
        payload.get("desc")
        or payload.get("message")
        or data_dict.get("desc")
        or data_dict.get("message")
        or "Xfyun RTASR realtime task failed"
    )
    return str(message), str(code) if code else None


class XfyunRtasrPcmFrameSender:
    def __init__(
        self,
        upstream_ws,
        *,
        frame_size: int = XFYUN_RTASR_FRAME_SIZE,
        frame_interval_seconds: float = XFYUN_RTASR_FRAME_INTERVAL_SECONDS,
        sleep=asyncio.sleep,
    ):
        self.upstream_ws = upstream_ws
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

        await self.upstream_ws.send(frame)

        if self.frame_interval_seconds > 0:
            self.next_send_at = (
                asyncio.get_running_loop().time() + self.frame_interval_seconds
            )


async def _client_to_upstream(client_ws: WebSocket, upstream_ws) -> None:
    while True:
        message = await client_ws.receive()
        message_type = message.get("type")
        if message_type == "websocket.disconnect":
            await upstream_ws.close()
            return

        text = message.get("text")
        if text is not None:
            await upstream_ws.send(text)
            continue

        data = message.get("bytes")
        if data is not None:
            await upstream_ws.send(data)


async def _upstream_to_client(client_ws: WebSocket, upstream_ws) -> None:
    async for message in upstream_ws:
        if isinstance(message, bytes):
            await client_ws.send_bytes(message)
        else:
            await client_ws.send_text(str(message))


async def _voxtral_realtime_caption_proxy(
    websocket: WebSocket,
    upstream_url: str | None,
) -> None:
    try:
        upstream = resolve_realtime_upstream_url(upstream_url)
    except HTTPException as exc:
        await websocket.close(code=1008, reason=str(exc.detail))
        return

    try:
        async with connect_websocket(
            upstream,
            **build_realtime_upstream_connect_options(),
        ) as upstream_ws:
            client_task = asyncio.create_task(
                _client_to_upstream(websocket, upstream_ws)
            )
            upstream_task = asyncio.create_task(
                _upstream_to_client(websocket, upstream_ws)
            )
            done, pending = await asyncio.wait(
                {client_task, upstream_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in done:
                task.result()
    except WebSocketDisconnect:
        return
    except Exception as exc:
        logger.warning("Realtime caption proxy failed: %s", exc)
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.close(code=1011, reason="Realtime caption proxy failed")


async def _wait_for_fun_asr_task_started(task_started: asyncio.Event) -> bool:
    try:
        await asyncio.wait_for(
            task_started.wait(), timeout=FUN_ASR_TASK_STARTED_TIMEOUT_SECONDS
        )
        return True
    except asyncio.TimeoutError:
        return False


async def _fun_asr_client_to_upstream(
    client_ws: WebSocket,
    upstream_ws,
    task_id: str,
    task_started: asyncio.Event,
) -> None:
    finish_sent = False
    while True:
        message = await client_ws.receive()
        message_type = message.get("type")
        if message_type == "websocket.disconnect":
            await upstream_ws.close()
            return

        text = message.get("text")
        if text is not None:
            payload = parse_app_realtime_message(text)
            if not payload:
                continue

            event_type = payload.get("type")
            if event_type == "input_audio_buffer.append":
                audio = decode_app_audio_payload(payload)
                if not audio:
                    continue
                if not await _wait_for_fun_asr_task_started(task_started):
                    await client_ws.send_text(
                        build_app_caption_error("Fun-ASR task did not start in time.")
                    )
                    await upstream_ws.close()
                    return
                await upstream_ws.send(audio)
                continue

            if (
                event_type == "input_audio_buffer.commit"
                and payload.get("final") is True
            ):
                if finish_sent:
                    continue
                finish_sent = True
                if not await _wait_for_fun_asr_task_started(task_started):
                    await client_ws.send_text(
                        build_app_caption_error("Fun-ASR task did not start in time.")
                    )
                    await upstream_ws.close()
                    return
                await upstream_ws.send(build_fun_asr_finish_task_message(task_id))
                continue

            continue

        data = message.get("bytes")
        if data is not None:
            if not await _wait_for_fun_asr_task_started(task_started):
                await client_ws.send_text(
                    build_app_caption_error("Fun-ASR task did not start in time.")
                )
                await upstream_ws.close()
                return
            await upstream_ws.send(data)


async def _fun_asr_upstream_to_client(
    client_ws: WebSocket,
    upstream_ws,
    task_started: asyncio.Event,
) -> None:
    previous_sentence_text = ""
    async for message in upstream_ws:
        if isinstance(message, bytes):
            continue

        try:
            payload = json.loads(str(message))
        except json.JSONDecodeError:
            continue
        if not isinstance(payload, dict):
            continue

        header = payload.get("header") or {}
        event = header.get("event") if isinstance(header, dict) else None

        if event == "task-started":
            task_started.set()
            continue

        if event == "result-generated":
            event_payload = payload.get("payload")
            if not isinstance(event_payload, dict):
                continue
            output = event_payload.get("output")
            if not isinstance(output, dict):
                continue
            sentence = output.get("sentence")
            if not isinstance(sentence, dict):
                continue
            delta, previous_sentence_text = extract_fun_asr_sentence_delta(
                sentence, previous_sentence_text
            )
            if delta:
                await client_ws.send_text(build_app_caption_delta(delta))
            continue

        if event == "task-finished":
            await client_ws.send_text(build_app_caption_done())
            return

        if event == "task-failed":
            code = (
                str(header.get("error_code") or "") if isinstance(header, dict) else ""
            )
            message = (
                str(header.get("error_message") or "Fun-ASR realtime task failed")
                if isinstance(header, dict)
                else "Fun-ASR realtime task failed"
            )
            await client_ws.send_text(build_app_caption_error(message, code or None))
            return


async def _fun_asr_realtime_caption_proxy(websocket: WebSocket) -> None:
    if not settings.DASHSCOPE_API_KEY.strip():
        await websocket.send_text(
            build_app_caption_error(
                "Fun-ASR realtime captions require DASHSCOPE_API_KEY."
            )
        )
        await websocket.close(code=1011, reason="Fun-ASR API key missing")
        return

    task_id = uuid.uuid4().hex
    task_started = asyncio.Event()

    try:
        async with connect_websocket(
            FUN_ASR_REALTIME_WS_URL,
            **build_fun_asr_connect_options(),
        ) as upstream_ws:
            await upstream_ws.send(build_fun_asr_run_task_message(task_id))
            client_task = asyncio.create_task(
                _fun_asr_client_to_upstream(
                    websocket, upstream_ws, task_id, task_started
                )
            )
            upstream_task = asyncio.create_task(
                _fun_asr_upstream_to_client(websocket, upstream_ws, task_started)
            )
            done, pending = await asyncio.wait(
                {client_task, upstream_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in done:
                task.result()
    except WebSocketDisconnect:
        return
    except Exception as exc:
        logger.warning("Fun-ASR realtime caption proxy failed: %s", exc)
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.send_text(
                build_app_caption_error("Fun-ASR realtime caption proxy failed.")
            )
            await websocket.close(code=1011, reason="Fun-ASR realtime proxy failed")


async def _send_xfyun_rtasr_end(
    upstream_ws,
    session_state: dict[str, str | None],
    session_ready: asyncio.Event,
) -> None:
    if not session_ready.is_set():
        try:
            await asyncio.wait_for(
                session_ready.wait(), timeout=XFYUN_RTASR_SESSION_ID_TIMEOUT_SECONDS
            )
        except asyncio.TimeoutError:
            pass
    await upstream_ws.send(build_xfyun_rtasr_end_message(session_state.get("id")))


async def _xfyun_rtasr_client_to_upstream(
    client_ws: WebSocket,
    upstream_ws,
    session_state: dict[str, str | None],
    session_ready: asyncio.Event,
) -> None:
    sender = XfyunRtasrPcmFrameSender(upstream_ws)
    finish_sent = False

    while True:
        message = await client_ws.receive()
        message_type = message.get("type")
        if message_type == "websocket.disconnect":
            await upstream_ws.close()
            return

        text = message.get("text")
        if text is not None:
            payload = parse_app_realtime_message(text)
            if not payload:
                continue

            event_type = payload.get("type")
            if event_type == "input_audio_buffer.append":
                if finish_sent:
                    continue
                audio = decode_app_audio_payload(payload)
                if not audio:
                    continue
                await sender.append(audio)
                continue

            if (
                event_type == "input_audio_buffer.commit"
                and payload.get("final") is True
            ):
                if finish_sent:
                    continue
                finish_sent = True
                await sender.flush_final()
                await _send_xfyun_rtasr_end(upstream_ws, session_state, session_ready)
                continue

            continue

        data = message.get("bytes")
        if data is not None and not finish_sent:
            await sender.append(data)


async def _xfyun_rtasr_upstream_to_client(
    client_ws: WebSocket,
    upstream_ws,
    session_state: dict[str, str | None],
    session_ready: asyncio.Event,
) -> None:
    transcript_state: dict[Any, str] = {}

    async for message in upstream_ws:
        if isinstance(message, bytes):
            continue

        try:
            payload = json.loads(str(message))
        except json.JSONDecodeError:
            continue
        if not isinstance(payload, dict):
            continue

        session_id = extract_xfyun_rtasr_session_id(payload)
        if session_id:
            session_state["id"] = session_id
            session_ready.set()

        error = extract_xfyun_rtasr_error(payload)
        if error:
            message_text, code = error
            await client_ws.send_text(build_app_caption_error(message_text, code))
            return

        if payload.get("msg_type") != "result" or payload.get("res_type") != "asr":
            continue

        delta, done = extract_xfyun_rtasr_delta(payload, transcript_state)
        if delta:
            await client_ws.send_text(build_app_caption_delta(delta))
        if done:
            await client_ws.send_text(build_app_caption_done())
            return


async def _xfyun_rtasr_realtime_caption_proxy(websocket: WebSocket) -> None:
    if not has_xfyun_rtasr_credentials():
        await websocket.send_text(
            build_app_caption_error(
                "Xfyun RTASR realtime captions require XFYUN_RTASR_APP_ID, "
                "XFYUN_RTASR_ACCESS_KEY_ID, and XFYUN_RTASR_ACCESS_KEY_SECRET."
            )
        )
        await websocket.close(code=1011, reason="Xfyun RTASR credentials missing")
        return

    try:
        upstream = build_xfyun_rtasr_ws_url()
    except HTTPException as exc:
        await websocket.send_text(build_app_caption_error(str(exc.detail)))
        await websocket.close(code=1008, reason=str(exc.detail))
        return

    session_state: dict[str, str | None] = {"id": None}
    session_ready = asyncio.Event()

    try:
        async with connect_websocket(
            upstream,
            **build_xfyun_rtasr_connect_options(),
        ) as upstream_ws:
            client_task = asyncio.create_task(
                _xfyun_rtasr_client_to_upstream(
                    websocket,
                    upstream_ws,
                    session_state,
                    session_ready,
                )
            )
            upstream_task = asyncio.create_task(
                _xfyun_rtasr_upstream_to_client(
                    websocket,
                    upstream_ws,
                    session_state,
                    session_ready,
                )
            )
            done, pending = await asyncio.wait(
                {client_task, upstream_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for task in pending:
                task.cancel()
            for task in done:
                task.result()
    except WebSocketDisconnect:
        return
    except Exception as exc:
        logger.warning("Xfyun RTASR realtime caption proxy failed: %s", exc)
        if websocket.client_state == WebSocketState.CONNECTED:
            await websocket.send_text(
                build_app_caption_error("Xfyun RTASR realtime caption proxy failed.")
            )
            await websocket.close(code=1011, reason="Xfyun RTASR realtime proxy failed")


@router.websocket("/ws")
async def realtime_caption_proxy(
    websocket: WebSocket,
    upstream_url: str | None = Query(default=None),
    provider: str | None = Query(default=None),
) -> None:
    await websocket.accept()
    try:
        provider_id = normalize_realtime_provider(provider)
    except HTTPException as exc:
        await websocket.close(code=1008, reason=str(exc.detail))
        return

    if provider_id == FUN_ASR_PROVIDER:
        await _fun_asr_realtime_caption_proxy(websocket)
        return

    if provider_id == XFYUN_RTASR_PROVIDER:
        await _xfyun_rtasr_realtime_caption_proxy(websocket)
        return

    await _voxtral_realtime_caption_proxy(websocket, upstream_url)
