import logging
import asyncio
import weakref
import os
from dataclasses import dataclass
from urllib.parse import urlparse

from fastapi import WebSocket

from app.api.security.auth_deps import resolve_local_profile_user_id
from app.config import settings
from app.services.core.auth import authenticate_token


logger = logging.getLogger(__name__)
_account_sockets: dict[str, weakref.WeakSet] = {}


async def close_account_websockets(subject: str) -> None:
    sockets = list(_account_sockets.pop(subject, ()))
    if sockets:
        await asyncio.gather(
            *(ws.close(code=4403, reason="Account deleted") for ws in sockets),
            return_exceptions=True,
        )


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


def _request_backend_origin(websocket: WebSocket) -> str | None:
    try:
        parsed = urlparse(str(websocket.url))
    except Exception:
        return None

    scheme = {"ws": "http", "wss": "https"}.get(parsed.scheme)
    if not scheme or not parsed.netloc:
        return None
    return f"{scheme}://{parsed.netloc}"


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

    # React Native's WebSocket implementations attach the HTTP(S) form of the
    # target WebSocket URL as Origin. Accept that same-backend origin in
    # addition to configured browser origins; a browser connecting cross-origin
    # still sends the page origin and remains subject to the allowlist.
    if normalized_origin == _request_backend_origin(websocket):
        return

    if normalized_origin not in allowed_origins:
        raise WebSocketAuthError(code=4403, reason="WebSocket origin not allowed")


async def require_websocket_auth(websocket: WebSocket, *, bearer: str | None = None) -> str | None:
    try:
        _validate_origin(websocket)

        token = bearer or _extract_access_token(websocket)
        if token:
            user = await authenticate_token(token, expected_type="access")
            if user is None:
                raise WebSocketAuthError(code=4401, reason="Invalid WebSocket token")
            from app.services.core.account_write_guard import account_write_subject

            account_write_subject.set(user.id)
            subject = str(user.id)
            from app.services.usage.runtime import bind_authenticated_account

            bind_authenticated_account(subject)
            _account_sockets.setdefault(subject, weakref.WeakSet()).add(websocket)
            return subject

        local_user_id = resolve_local_profile_user_id(
            websocket.query_params.get("local_profile_id")
        )
        if local_user_id:
            return local_user_id

        raise WebSocketAuthError(code=4401, reason="Missing WebSocket credentials")
    except WebSocketAuthError as exc:
        logger.warning(
            "WebSocket rejected: path=%s code=%s reason=%s origin=%s backend_origin=%s",
            websocket.url.path,
            exc.code,
            exc.reason,
            websocket.headers.get("origin") or "missing",
            _request_backend_origin(websocket) or "unknown",
        )
        await websocket.close(code=exc.code, reason=exc.reason)
        return None
