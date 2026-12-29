"""Authenticated self-hosted Live Assistant transport and local Lab handlers."""

import asyncio
import logging
import sys
import time
from contextlib import suppress
from dataclasses import dataclass

from fastapi import (
    APIRouter,
    Body,
    Depends,
    HTTPException,
    Request,
    WebSocket,
    WebSocketDisconnect,
    WebSocketException,
)
from pydantic import ValidationError
from starlette.requests import HTTPConnection

from app.api.deps.auth import (
    AuthenticatedPrincipal,
    require_current_user,
)
from app.api.security.websocket_auth import require_websocket_auth
from app.assistant_config import MODEL_PROFILES
from app.config import settings
from app.models import assistant as m
from app.services.assistant.compact_audio import decode_mic
from app.services.assistant.configured import (
    assistant_allowed,
    available_models,
    open_live_session,
)
from app.services.assistant.queries import bind_learning_queries
from app.services.assistant.session import (
    Conversation,
    initial_tools,
    negotiate_camera,
    provider_close,
)
from app.services.core.auth import verify_token
from app.services.core.observability import log_event


async def require_product_surface(connection: HTTPConnection) -> None:
    # The loopback fixture mounts its own HTTP and socket routes separately.
    if getattr(connection.app.state, "assistant_fixture", False):
        if connection.scope["type"] == "websocket":
            raise WebSocketException(code=4403)
        raise HTTPException(404)


router = APIRouter(
    prefix="/api/assistant/v2",
    include_in_schema=False,
    dependencies=[Depends(require_product_surface)],
)
_sessions: dict[str, Conversation] = {}
_opening: set[str] = set()


@router.post("/query")
async def query(
    action: m.ServerAction,
    request: Request,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
):
    user = str(principal.user_id)
    if not assistant_allowed(user):
        raise HTTPException(403, "assistant_unavailable")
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
MIC_BYTES_PER_SECOND = 96 * 1024
LIVE_MIC_BURST_BYTES = 4 * MIC_BYTES_PER_SECOND
TERMINAL_DISCONNECTS = {1000, 1008, 4001, 4401, 4403}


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


@dataclass
class _LabAccess:
    start_event_id: str
    token_version: int
    expires_at: int
    timer: asyncio.TimerHandle | None = None

    def arm(self, s: Conversation, ws: WebSocket):
        if self.timer:
            self.timer.cancel()

        async def expire():
            # A queued callback cannot retire a renewed or reattached transport.
            if s.socket is ws and self.timer is timer:
                await retire(s, 4401, "access_token_expired")

        timer = self.timer = asyncio.get_running_loop().call_later(
            self.expires_at - time.time(), lambda: asyncio.create_task(expire())
        )


async def renew_lab_access(
    request: Request,
    start_event_id: m.Id = Body(embed=True),
    principal: AuthenticatedPrincipal = Depends(require_current_user),
) -> int:
    # Only the live fixture mounts this endpoint. Authority comes from the
    # authenticated HTTP request, never from an assistant frame or a cookie.
    s = _sessions.get(str(principal.user_id))
    if not s or s.scope != "lab-live" or s.closed or not s.attached.is_set():
        raise HTTPException(409, "not_attached")
    ws = s.socket
    if ws is None or ws.state.lab_access.start_event_id != start_event_id:
        raise HTTPException(409, "not_attached")
    access: _LabAccess = ws.state.lab_access
    now = int(time.time())
    expires_at = principal.token_expires_at
    if (
        available_models(s.user).get(s.start.model_id) != s.models
        or principal.token_version != access.token_version
        or access.expires_at <= now
        or not expires_at
        or expires_at <= access.expires_at
    ):
        raise HTTPException(403, "access_not_renewed")
    # No await between checking ownership and replacing the read authority.
    s.execute_server = bind_learning_queries(
        ws.app, {"authorization": request.headers["authorization"]}
    )
    access.expires_at = expires_at
    access.arm(s, ws)
    return expires_at - now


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
    await serve_socket(ws, scope="product")


async def serve_socket(
    ws: WebSocket,
    *,
    provider_factory=None,
    scope: str,
    server_executor=None,
    audio_enabled=True,
):
    # Policy is bound by the route, never selected via an untrusted frame.
    # Browser WS cannot set Authorization. Never put a bearer in its URL or echo it.
    protocols = ws.scope.get("subprotocols", [])
    if (
        scope in {"lab-live", "lab-scripted"}
        and "noquitlingo-assistant-lab-v2" in protocols
    ):
        protocol = "noquitlingo-assistant-lab-v2"  # also observes arguments for server-owned calls
    else:
        protocol = (
            "noquitlingo-assistant-v2"
            if "noquitlingo-assistant-v2" in protocols
            else None
        )
    bearer = (
        next((p[7:] for p in protocols if p.startswith("bearer.")), None)
        if protocol
        else None
    )
    if ws.query_params or settings.USAGE_ENFORCEMENT != "self_hosted":
        await ws.close(code=4403)
        return
    user = await require_websocket_auth(ws, bearer=bearer)
    if not user:
        return
    authorization = (
        f"Bearer {bearer}" if bearer else ws.headers.get("authorization", "")
    )
    access = None
    if server_executor is None:
        server_executor = bind_learning_queries(
            ws.app, {"authorization": authorization}
        )
    # Keep the base protocol's authentication and Lab capability boundaries.
    # The optional suffix only changes binary frames for continuous sessions.
    compact = bool(
        protocol and sys.byteorder == "little" and protocol + ".ima" in protocols
    )
    await ws.accept(subprotocol=protocol + ".ima" if protocol and compact else protocol)
    if not assistant_allowed(user):
        await ws.close(code=4404, reason="provider_unavailable")
        return
    s = None
    retryable_drop = False
    opened_at = time.monotonic()
    peer_code = last_audio_at = None
    longest_gap = 0.0
    peak_audio_bytes = peak_controls = 0
    stage = "client_start"

    async def fail(code: int, reason: str):
        # A client can reconnect as soon as it sees the close frame, before
        # ws.close() returns. Retire only the conversation this socket owns.
        if s and s.transport_owner is ws:
            await s.close(code, reason)
        else:
            with suppress(Exception):
                await ws.close(code=code, reason=reason)

    try:
        raw = await asyncio.wait_for(ws.receive_text(), 6)
        if len(raw) > 4096:
            raise ValueError
        start = m.Start.model_validate_json(raw)
        if scope == "lab-live":
            # The handshake checked the account. Pin its signed bounds to this
            # particular start, separately from the conversation idle clock.
            claims = verify_token(authorization.partition(" ")[2].strip())
            if not claims or not claims.expires_at or str(claims.user_id) != user:
                await ws.close(code=4401, reason="access_token_expired")
                return
            access = _LabAccess(start.event_id, claims.token_version, claims.expires_at)
        grant = {
            "gemini": "allow_google_live_for_session",
            "openai": "allow_openai_realtime_for_session",
            "openai_live": "allow_openai_live_for_session",
        }
        if (
            MODEL_PROFILES[start.model_id].provider != start.provider
            or start.permission != grant[start.provider]
        ):
            raise ValueError("wrong_recipient")
        if scope in {"lab-chat", "lab-scripted"} and start.model_id != "gemini-4-live":
            raise ValueError("wrong_mode")
        camera_limits = negotiate_camera(start, scope)
        models = None
        if scope != "lab-scripted":
            models = available_models(user).get(start.model_id)
            if not models:
                await ws.close(code=4404, reason="provider_unavailable")
                return
        existing = _sessions.get(user)
        if existing and existing.closed:
            _sessions.pop(user, None)
            existing = None
        if settings.LIVE_ASSISTANT_DIAGNOSTICS and start.provider == "openai_live":
            log_event(
                logging.getLogger(__name__),
                "assistant.live.start",
                fields={
                    "model": start.model_id,
                    "platform": start.platform,
                    "scope": scope,
                    "resume": start.resume,
                    "existing": existing is not None,
                },
            )
        if start.resume:
            if (
                not existing
                or existing.scope != scope
                or existing.output_task is None
                or existing.recovering
                or existing.models != models
                or existing.start.model_id != start.model_id
                or existing.start.provider != start.provider
                or existing.start.session_id != start.session_id
                or existing.start.generation != start.generation
                or existing.start.capabilities != start.capabilities
                or existing.start.platform != start.platform
                or existing.start.camera_version != start.camera_version
                or (
                    access
                    and existing.transport_owner.state.lab_access.token_version
                    != access.token_version
                )
            ):
                await ws.close(code=4409, reason="journal_unavailable")
                return
            # A matching resume can beat the old reader to its disconnect
            # while it awaits an image or audio send. Never force a handoff.
            if scope == "lab-live" and existing.socket is not None:
                with suppress(TimeoutError):
                    async with asyncio.timeout(5):
                        await existing.detached.wait()
            if (
                existing.socket is not None
                or existing.closed
                or existing.recovering
                or _sessions.get(user) is not existing
            ):
                await ws.close(code=4409, reason="journal_unavailable")
                return
            if access and access.expires_at <= time.time():
                await ws.close(code=4401, reason="access_token_expired")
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
                if scope in {"lab-live", "product"}:
                    provider = await open_while_connected(ws, start, opening)
                    if provider is None:
                        return
                    if access and access.expires_at <= time.time():
                        await provider.close()
                        await ws.close(code=4401, reason="access_token_expired")
                        return
                else:
                    provider = await asyncio.wait_for(opening, 15)
                s = Conversation(
                    user,
                    start,
                    provider,
                    scope=scope,
                    models=models,
                    camera_limits=camera_limits,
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
        if access:
            ws.state.lab_access = access
            access.arm(s, ws)
        stage = "client_attach"
        await s.attach(
            ws,
            trace_server_calls=protocol == "noquitlingo-assistant-lab-v2",
            compact_audio=compact,
        )
        window = refill_at = time.monotonic()
        mic_credit = float(MIC_BYTES_PER_SECOND)
        byte_count = controls = 0
        while not s.closed:
            stage = "client_receive"
            incoming = await ws.receive()
            if incoming["type"] == "websocket.disconnect":
                peer_code = incoming.get("code")
                retryable_drop = peer_code not in TERMINAL_DISCONNECTS
                break
            if s.socket is not ws:
                retryable_drop = True
                break
            now = time.monotonic()
            if now - window >= 1:
                window = now
                byte_count = controls = 0
            pcm = incoming.get("bytes")
            if pcm is not None:
                stage = "client_audio"
                if s.diagnostics:
                    s.diagnostics.mic_wire_bytes += len(pcm)
                if s.compact_audio:
                    pcm = decode_mic(pcm)
                byte_count += len(pcm)
                peak_audio_bytes = max(peak_audio_bytes, byte_count)
                if last_audio_at is not None:
                    longest_gap = max(longest_gap, now - last_audio_at)
                last_audio_at = now
                if not s.audio_enabled or not 0 < len(pcm) <= 32768 or len(pcm) % 2:
                    raise ValueError
                if start.provider == "openai_live":
                    # A delayed TCP stream can release several seconds of PCM at once.
                    # Bank unused bandwidth, not audio. The adapter limits playback lag.
                    mic_credit = min(
                        LIVE_MIC_BURST_BYTES,
                        mic_credit + (now - refill_at) * MIC_BYTES_PER_SECOND,
                    ) - len(pcm)
                    refill_at = now
                    over_limit = mic_credit < 0
                else:
                    over_limit = byte_count > MIC_BYTES_PER_SECOND
                if over_limit:
                    await fail(1008, "input_rate")
                    break
                if not s.recovering:
                    await s.provider.send_audio(pcm)
            else:
                stage = "client_control"
                text = incoming.get("text") or ""
                controls += 1
                peak_controls = max(peak_controls, controls)
                # A final in-flight frame can arrive while the client learns
                # of an upstream replacement. Validate it, but never replay it.
                accept_frame = s.camera_active or (
                    s.recovering and s.camera_limits is not None
                )
                limit = m.MAX_CAMERA_BASE64 + 2048 if accept_frame else 32768
                if controls > 48:
                    await fail(1008, "input_rate")
                    break
                if not 0 < len(text) <= limit:
                    raise ValueError
                msg = m.MESSAGE.validate_json(text)
                if len(text) > 32768 and not isinstance(msg, m.CameraFrame):
                    raise ValueError
                if isinstance(msg, m.Control) and msg.type == "input.end":
                    last_audio_at = None  # A muted mic is not a transport stall.
                stage = (
                    msg.type
                )  # Validated literal, never the raw control or its content.
                if s.diagnostics:
                    s.diagnostics.begin_control(stage)
                try:
                    await s.receive(msg)
                finally:
                    if s.diagnostics:
                        s.diagnostics.end_control()
                del incoming, msg, text
    except WebSocketDisconnect as exc:
        peer_code = exc.code
        retryable_drop = peer_code not in TERMINAL_DISCONNECTS
    except TimeoutError as exc:
        if s and s.diagnostics:
            s.diagnostics.failure(stage, exc)
        code, reason = (
            (1011, "session_timeout")
            if scope == "lab-live"
            else (1008, "invalid_session")
        )
        await fail(code, reason)
    except (ValidationError, ValueError) as exc:
        if s and s.diagnostics:
            s.diagnostics.failure(stage, exc)
        await fail(1008, "invalid_session")
    except Exception as exc:
        if s and s.diagnostics:
            s.diagnostics.failure(stage, exc)
        code, reason = (
            provider_close(exc)
            if scope == "lab-live"
            else (1011, "session_unavailable")
        )
        await fail(code, reason)
    finally:
        if access and access.timer:
            access.timer.cancel()
        if s and scope == "product":
            # Never log peer-supplied reason strings, session IDs or provider messages.
            code, cause = s.close_status or (
                peer_code,
                "peer_disconnect" if peer_code is not None else "transport_detached",
            )
            log_event(
                logging.getLogger(__name__),
                "assistant.socket.closed",
                fields={
                    "code": code,
                    "cause": cause,
                    "stage": stage,
                    "peer_code": peer_code,
                    "retryable_drop": retryable_drop,
                    "model": s.start.model_id,
                    "platform": s.start.platform,
                    "duration_ms": round((time.monotonic() - opened_at) * 1000),
                    "max_mic_gap_ms": round(longest_gap * 1000),
                    "peak_mic_window_bytes": peak_audio_bytes,
                    "peak_control_window_count": peak_controls,
                },
            )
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
