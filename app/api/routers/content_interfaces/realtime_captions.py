import asyncio
import base64
import json
import logging
import uuid
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, Query, WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState
from websockets.asyncio.client import connect as connect_websocket

from app.config import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/realtime-captions", tags=["realtime-captions"])

VOXTRAL_PROVIDER = "voxtral"
FUN_ASR_PROVIDER = "fun_asr"
FUN_ASR_REALTIME_WS_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference"
FUN_ASR_TASK_STARTED_TIMEOUT_SECONDS = 10.0

PROVIDER_LABELS = {
    VOXTRAL_PROVIDER: "Voxtral Realtime",
    FUN_ASR_PROVIDER: "Fun-ASR Realtime",
}


def _provider_id(value: str | None) -> str:
    normalized = (value or "").strip().lower().replace("-", "_")
    if normalized in {"funasr", "dashscope", "aliyun"}:
        return FUN_ASR_PROVIDER
    return normalized


def get_enabled_realtime_caption_providers() -> list[str]:
    providers: list[str] = []
    configured = settings.REALTIME_CAPTION_ENABLED_PROVIDERS or [VOXTRAL_PROVIDER]
    for provider in configured:
        provider_id = _provider_id(provider)
        if provider_id not in PROVIDER_LABELS or provider_id in providers:
            continue
        providers.append(provider_id)
    return providers or [VOXTRAL_PROVIDER]


def normalize_realtime_provider(provider: str | None) -> str:
    provider_id = _provider_id(provider) or _provider_id(settings.REALTIME_CAPTION_PROVIDER)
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
        providers.append({"id": provider, "label": PROVIDER_LABELS[provider]})

    provider_ids = {provider["id"] for provider in providers}
    default_provider = _provider_id(settings.REALTIME_CAPTION_PROVIDER) or VOXTRAL_PROVIDER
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


def build_realtime_upstream_connect_options() -> dict[str, object]:
    proxy = settings.PROXY_URL.strip() or True
    headers = build_realtime_upstream_headers()
    return {
        "additional_headers": headers or None,
        "max_size": None,
        "proxy": proxy,
    }


def build_fun_asr_headers(api_key: str | None = None) -> dict[str, str]:
    token = (settings.DASHSCOPE_API_KEY if api_key is None else api_key).strip()
    if not token:
        return {}
    return {"Authorization": f"Bearer {token}"}


def build_fun_asr_connect_options() -> dict[str, object]:
    proxy = settings.PROXY_URL.strip() or True
    headers = build_fun_asr_headers()
    return {
        "additional_headers": headers or None,
        "max_size": None,
        "proxy": proxy,
    }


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

            if event_type == "input_audio_buffer.commit" and payload.get("final") is True:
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
            code = str(header.get("error_code") or "") if isinstance(header, dict) else ""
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
            build_app_caption_error("Fun-ASR realtime captions require DASHSCOPE_API_KEY.")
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

    await _voxtral_realtime_caption_proxy(websocket, upstream_url)
