"""Local-development transport only. The enclosing router excludes hosted deployments."""

import asyncio
import time
from contextlib import suppress

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from pydantic import ValidationError

from app.api.deps.auth import get_current_user_id
from app.api.security.websocket_auth import require_websocket_auth
from app.config import settings
from app.models import assistant as m
from app.services.assistant.configured import (
    PROFILES,
    available_models,
    open_live_session,
)
from app.services.assistant.queries import bind_learning_queries
from app.services.assistant.session import Conversation, initial_tools, provider_close

router = APIRouter(prefix="/api/assistant/v2", include_in_schema=False)
_sessions: dict[str, Conversation] = {}
_opening: set[str] = set()


@router.get("/providers")
async def providers(
    response: Response, user: str = Depends(get_current_user_id)
) -> m.Providers:
    response.headers["Cache-Control"] = "no-store"
    return m.Providers(providers=list(available_models()))


@router.post("/query")
async def query(
    action: m.ServerAction, request: Request, user: str = Depends(get_current_user_id)
):
    headers = {
        key: request.headers[key]
        for key in ("authorization", "cookie")
        if key in request.headers
    }
    try:
        async with asyncio.timeout(12):
            return await bind_learning_queries(request.app, headers)(action, user)
    except TimeoutError as exc:
        raise HTTPException(503, "query_deadline") from exc


SESSION_TIMEOUT_SECONDS = 600


async def retire(s: Conversation, code=1000, reason=""):
    for timer in (getattr(s, "grace", None), getattr(s, "expiry", None)):
        if timer:
            timer.cancel()
    await s.close(code, reason)
    if _sessions.get(s.user) is s:
        _sessions.pop(s.user, None)


def schedule_expiry(s: Conversation):
    loop = asyncio.get_running_loop()

    def expire():
        if s.closed:
            return
        if s.scope == "lab-live":
            # Keep an active exchange. Raw mic silence, camera samples and reattachment
            # are not conversation turns and cannot keep an unused provider alive.
            remaining = (
                s.last_turn_activity + SESSION_TIMEOUT_SECONDS - time.monotonic()
            )
            if remaining > 0:
                s.expiry = loop.call_later(remaining, expire)
            else:
                asyncio.create_task(retire(s, 4408, "idle_timeout"))
        else:
            asyncio.create_task(retire(s))

    s.expiry = loop.call_later(SESSION_TIMEOUT_SECONDS, expire)


async def retire_if_detached(s: Conversation, ws: WebSocket):
    if s.socket is None and s.transport_owner is ws:
        await retire(s)


async def open_while_connected(ws: WebSocket, start: m.Start, opening):
    # Cancel can arrive while the provider is still negotiating. Nothing except
    # session.stop is valid before session.ready, and there is no journal yet.
    connect = asyncio.create_task(opening)
    incoming = asyncio.create_task(ws.receive())
    handed_off = False
    try:
        done, _ = await asyncio.wait(
            (connect, incoming), timeout=15, return_when=asyncio.FIRST_COMPLETED
        )
        if not done:
            raise TimeoutError
        if incoming not in done:
            # Release the socket's single reader before entering the receive loop.
            incoming.cancel()
            await asyncio.gather(incoming, return_exceptions=True)
            provider = connect.result()
            handed_off = True
            return provider
        connect.cancel()
        message = incoming.result()
        if message["type"] != "websocket.disconnect":
            text = message.get("text") or ""
            if not 0 < len(text) <= 4096:
                raise ValueError("invalid_control")
            stop = m.Control.model_validate_json(text)
            if (
                stop.type != "session.stop"
                or stop.session_id != start.session_id
                or stop.generation != start.generation
            ):
                raise ValueError("unexpected_message_during_start")
            await ws.close()
        return None
    finally:
        incoming.cancel()
        if not handed_off:
            # A disconnect can win on the same loop tick as a successful open.
            connect.cancel()
            with suppress(asyncio.CancelledError, Exception):
                provider = await connect
                await provider.close()


@router.websocket("/ws")
async def socket(ws: WebSocket):
    await serve_socket(
        ws, scope="product", camera_enabled=settings.LIVE_ASSISTANT_CAMERA_DEV_ENABLED
    )


async def serve_socket(
    ws: WebSocket,
    *,
    provider_factory=None,
    scope: str,
    camera_enabled: bool,
    server_executor=None,
    audio_enabled=True,
):
    # Policy is bound by the route, never selected via an untrusted frame.
    # Browser WS cannot set Authorization. Never put a bearer in its URL or echo it.
    protocols = ws.scope.get("subprotocols", [])
    if scope in {"lab-live", "lab-scripted"} and "lumora-assistant-lab-v2" in protocols:
        protocol = (
            "lumora-assistant-lab-v2"  # also observes arguments for server-owned calls
        )
    else:
        protocol = "lumora-assistant-v2" if "lumora-assistant-v2" in protocols else None
    bearer = (
        next((p[7:] for p in protocols if p.startswith("bearer.")), None)
        if protocol
        else None
    )
    if ws.query_params:
        await ws.close(code=4403)
        return
    user = await require_websocket_auth(ws, bearer=bearer)
    if not user:
        return
    if server_executor is None:
        authorization = (
            f"Bearer {bearer}" if bearer else ws.headers.get("authorization", "")
        )
        server_executor = bind_learning_queries(
            ws.app, {"authorization": authorization}
        )
    await ws.accept(subprotocol=protocol)
    s = None
    retryable_drop = False
    try:
        raw = await asyncio.wait_for(ws.receive_text(), 6)
        if len(raw) > 4096:
            raise ValueError
        start = m.Start.model_validate_json(raw)
        if scope == "lab-chat" and start.camera_version is not None:
            raise ValueError("text_only")
        grant = {
            "gemini": "allow_google_live_for_session",
            "openai": "allow_openai_realtime_for_session",
            "openai_live": "allow_openai_live_for_session",
        }
        if start.permission != grant[start.provider]:
            raise ValueError("wrong_recipient")
        if scope in {"lab-chat", "lab-scripted"} and start.provider != "gemini":
            raise ValueError("wrong_mode")
        if start.camera_version is not None and (
            not PROFILES[start.provider].supports_camera
            or (
                start.provider != "gemini"
                and (scope != "lab-live" or start.camera_version != 2)
            )
        ):
            raise ValueError("camera_not_admitted")
        models = None
        if scope != "lab-scripted":
            models = available_models().get(start.provider)
            if not models:
                await ws.close(code=4404, reason="provider_unavailable")
                return
        existing = _sessions.get(user)
        if existing and existing.closed:
            _sessions.pop(user, None)
            existing = None
        if start.resume:
            if (
                not existing
                or existing.scope != scope
                or existing.socket is not None
                or existing.recovering
                or existing.models != models
                or existing.start.provider != start.provider
                or existing.start.session_id != start.session_id
                or existing.start.generation != start.generation
                or existing.start.capabilities != start.capabilities
                or existing.start.platform != start.platform
                or existing.start.camera_version != start.camera_version
            ):
                await ws.close(code=4409, reason="journal_unavailable")
                return
            s = existing
            s.execute_server = server_executor
        else:
            grace = getattr(existing, "grace", None)
            if (
                existing
                and existing.scope == scope == "lab-live"
                and existing.socket is None
                and grace
                and not grace.cancelled()
            ):
                remaining = max(0, grace.when() - asyncio.get_running_loop().time())
                await ws.close(
                    code=4429, reason=f"reattach_grace:{int(remaining * 1000)}"
                )
                return
            if existing or user in _opening or len(_opening) + len(_sessions) >= 4:
                await ws.close(code=4429, reason="capacity")
                return
            _opening.add(user)
            try:
                tools = initial_tools(start)
                opening = (
                    provider_factory(user, tools)
                    if provider_factory
                    else open_live_session(
                        start.provider,
                        user,
                        tools,
                        models=models,
                        diagnostic_usage=scope == "lab-live",
                    )
                )
                if scope == "lab-live":
                    provider = await open_while_connected(ws, start, opening)
                    if provider is None:
                        return
                else:
                    provider = await asyncio.wait_for(opening, 15)
                s = Conversation(
                    user,
                    start,
                    provider,
                    scope=scope,
                    models=models,
                    camera_enabled=camera_enabled,
                    server_executor=server_executor,
                    audio_enabled=audio_enabled,
                )
                _sessions[user] = s
                schedule_expiry(s)
            finally:
                _opening.discard(user)
        grace = getattr(s, "grace", None)
        if grace:
            grace.cancel()
        await s.attach(ws, trace_server_calls=protocol == "lumora-assistant-lab-v2")
        window = time.monotonic()
        byte_count = controls = 0
        while not s.closed:
            incoming = await ws.receive()
            if incoming["type"] == "websocket.disconnect":
                retryable_drop = incoming.get("code") not in (1000, 1008, 4401, 4403)
                break
            if s.socket is not ws:
                retryable_drop = True
                break
            if time.monotonic() - window >= 1:
                window = time.monotonic()
                byte_count = controls = 0
            pcm = incoming.get("bytes")
            if pcm is not None:
                byte_count += len(pcm)
                if not s.audio_enabled or not 0 < len(pcm) <= 32768 or len(pcm) % 2:
                    raise ValueError
                if byte_count > 98304:
                    await ws.close(code=1008, reason="input_rate")
                    break
                if not s.recovering:
                    await s.provider.send_audio(pcm)
            else:
                text = incoming.get("text") or ""
                controls += 1
                # A final in-flight frame can arrive while the client learns
                # of an upstream replacement. Validate it, but never replay it.
                accept_frame = s.camera_active or (
                    s.recovering and s.camera_limits is not None
                )
                limit = m.MAX_CAMERA_BASE64 + 2048 if accept_frame else 32768
                if controls > 48:
                    await ws.close(code=1008, reason="input_rate")
                    break
                if not 0 < len(text) <= limit:
                    raise ValueError
                msg = m.MESSAGE.validate_json(text)
                if len(text) > 32768 and not isinstance(msg, m.CameraFrame):
                    raise ValueError
                await s.receive(msg)
                del incoming, msg, text
    except WebSocketDisconnect as exc:
        retryable_drop = exc.code not in (1000, 1008, 4401, 4403)
    except TimeoutError:
        code, reason = (
            (1011, "session_timeout")
            if scope == "lab-live"
            else (1008, "invalid_session")
        )
        with suppress(Exception):
            await ws.close(code=code, reason=reason)
    except (ValidationError, ValueError):
        with suppress(Exception):
            await ws.close(code=1008, reason="invalid_session")
    except Exception as exc:
        code, reason = (
            provider_close(exc)
            if scope == "lab-live"
            else (1011, "session_unavailable")
        )
        with suppress(Exception):
            await ws.close(code=code, reason=reason)
    finally:
        if s and (s.transport_owner is ws or s.closed):
            s.detach(ws)
            # Only a connection that reached session.ready can be resumed.
            if (
                retryable_drop
                and s.output_task is not None
                and not s.closed
                and not s.recovering
            ):
                s.grace = asyncio.get_running_loop().call_later(
                    12, lambda: asyncio.create_task(retire_if_detached(s, ws))
                )
            else:
                await retire(s)
