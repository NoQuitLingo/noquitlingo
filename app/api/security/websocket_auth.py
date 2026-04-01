import os
from dataclasses import dataclass
from urllib.parse import urlparse

from fastapi import WebSocket

from app.config import settings
from app.services.core.auth import verify_token


DEV_WS_ORIGINS = {
    "http://localhost:3000",
    "http://localhost:5173",
    "http://localhost:8081",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:8081",
    "http://127.0.0.1:8000",
}


@dataclass
class WebSocketAuthError(Exception):
    code: int
    reason: str


def _is_debug_enabled() -> bool:
    return os.getenv("DEBUG", "false").lower() == "true"


def _normalize_origin(origin: str) -> str | None:
    raw = (origin or "").strip()
    if not raw:
        return None

    try:
        parsed = urlparse(raw)
    except Exception:
        return None

    if parsed.scheme not in {"http", "https", "exp"}:
        return None
    if not parsed.netloc:
        return None

    return f"{parsed.scheme}://{parsed.netloc}"


def _allowed_ws_origins() -> set[str]:
    if settings.WS_ALLOWED_ORIGINS:
        candidates = settings.WS_ALLOWED_ORIGINS
    elif settings.CORS_ALLOWED_ORIGINS:
        candidates = settings.CORS_ALLOWED_ORIGINS
    elif _is_debug_enabled():
        candidates = list(DEV_WS_ORIGINS)
    else:
        candidates = []

    normalized = {
        origin
        for origin in (_normalize_origin(item) for item in candidates)
        if origin is not None
    }
    return normalized


def _extract_access_token(websocket: WebSocket) -> str | None:
    query_token = websocket.query_params.get("token") or websocket.query_params.get(
        "access_token"
    )
    if query_token:
        return query_token.strip()

    auth_header = websocket.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        token = auth_header.split(" ", 1)[1].strip()
        if token:
            return token

    return None


def _validate_origin(websocket: WebSocket) -> None:
    origin_header = websocket.headers.get("origin")
    allowed_origins = _allowed_ws_origins()

    if not origin_header:
        if settings.WS_ALLOW_MISSING_ORIGIN:
            return
        raise WebSocketAuthError(code=4403, reason="WebSocket origin is required")

    normalized_origin = _normalize_origin(origin_header)
    if not normalized_origin:
        raise WebSocketAuthError(code=4403, reason="Invalid WebSocket origin")

    if normalized_origin not in allowed_origins:
        raise WebSocketAuthError(code=4403, reason="WebSocket origin not allowed")


async def require_websocket_auth(websocket: WebSocket) -> str | None:
    try:
        _validate_origin(websocket)

        token = _extract_access_token(websocket)
        if not token:
            raise WebSocketAuthError(code=4401, reason="Missing WebSocket token")

        token_data = verify_token(token, expected_type="access")
        if not token_data or token_data.user_id is None:
            raise WebSocketAuthError(code=4401, reason="Invalid WebSocket token")

        return str(token_data.user_id)
    except WebSocketAuthError as exc:
        await websocket.close(code=exc.code, reason=exc.reason)
        return None
