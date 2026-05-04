import asyncio
import logging
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, Query, WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState
from websockets.asyncio.client import connect as connect_websocket

from app.config import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/realtime-captions", tags=["realtime-captions"])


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


def resolve_realtime_upstream_url(upstream_url: str | None) -> str:
    candidate = (upstream_url or "").strip() or settings.REALTIME_CAPTION_DEFAULT_WS_URL
    parsed = urlparse(candidate)
    if parsed.scheme not in {"ws", "wss"} or not parsed.netloc:
        raise HTTPException(
            status_code=400,
            detail="Realtime caption upstream must be a ws:// or wss:// URL.",
        )
    return candidate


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


@router.websocket("/ws")
async def realtime_caption_proxy(
    websocket: WebSocket,
    upstream_url: str | None = Query(default=None),
) -> None:
    await websocket.accept()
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
