"""Opt-in server error reports, separate from content-bearing local logs.

No global SDK init or automatic integrations: only explicitly prepared error
metadata can leave this boundary. Local-Only and embedded backends stay off.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import re
import sys
from collections import deque
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect
from starlette.websockets import WebSocketDisconnect

logger = logging.getLogger(__name__)
_ROOT = Path(__file__).resolve().parents[3]
_SYMBOL = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,99}\Z")
_RELEASE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.+@-]{0,127}\Z")
_ROUTE = re.compile(r"/[A-Za-z0-9_{}:/.-]{0,199}\Z")
_ACCOUNT = re.compile(r"sentry-[a-f0-9]{64}\Z")
_PURPOSE = b"lumoralingo:sentry:account:v1\0"
_SCOPE: ContextVar[dict | None] = ContextVar("backend_error_scope", default=None)
_MARKER = "_noquitlingo_sentry_capture"


@dataclass(frozen=True)
class _PreparedError:
    payload: dict[str, Any]


@dataclass
class _Reporter:
    client: Any
    environment: str
    release: str
    identity_key: bytes = field(repr=False)
    identity_scope: bytes
    generation: str


_reporter: _Reporter | None = None


def _configuration(settings) -> tuple[str, str, str, bytes, bytes] | None:
    # A local marker is enough to deny, even if DATABASE_URL is inconsistent.
    # Frozen execution and the unfrozen sidecar entrypoint are also hard stops.
    if (
        not settings.SENTRY_ENABLED
        or settings.NOQUITLINGO_EMBEDDED_BACKEND
        or settings.NOQUITLINGO_LOCAL_DATABASE_PATH.strip()
        or settings.NOQUITLINGO_LOCAL_PROFILE_ID.strip()
        or getattr(sys, "frozen", False)
    ):
        return None
    dsn = settings.SENTRY_DSN.get_secret_value().strip()
    environment = settings.SENTRY_ENVIRONMENT.strip()
    release = settings.SENTRY_RELEASE.strip() or settings.RELEASE_VERSION.strip()
    try:
        parsed = urlsplit(dsn)
        valid_dsn = (
            parsed.scheme == "https"
            and bool(parsed.hostname)
            and bool(parsed.username)
            and parsed.password is None
            and not parsed.query
            and not parsed.fragment
            and parsed.path.rsplit("/", 1)[-1].isdigit()
        )
        port = parsed.port or 443
    except ValueError:
        valid_dsn = False
    if (
        not valid_dsn
        or environment not in {"development", "staging", "production"}
        or not _RELEASE.fullmatch(release)
    ):
        logger.warning(
            "Backend Sentry disabled: explicit HTTPS DSN, environment and release are required"
        )
        return None
    key = settings.SENTRY_PSEUDONYM_KEY.get_secret_value().encode("utf-8")
    if key and len(key) < 32:
        logger.warning(
            "Backend Sentry identity disabled: use a dedicated key of at least 32 bytes"
        )
        key = b""
    identity_scope = "\0".join(
        (environment, parsed.hostname.lower(), str(port), parsed.path)
    ).encode("utf-8")
    return dsn, environment, release, key, identity_scope


def _error_only_transport(inner):
    from sentry_sdk.transport import HttpTransport, Transport

    class ErrorOnlyTransport(Transport):
        def __init__(self, options):
            super().__init__(options)
            self.inner = inner if inner is not None else HttpTransport(options)

        def capture_envelope(self, envelope):
            # before_send protects errors, not SDK metrics/sessions/attachments.
            # Deny every non-error product at the actual transport boundary too.
            if envelope.items and all(item.type == "event" for item in envelope.items):
                self.inner.capture_envelope(envelope)

        def flush(self, timeout, callback=None):
            return self.inner.flush(timeout, callback)

        def kill(self):
            return self.inner.kill()

        def is_healthy(self):
            return self.inner.is_healthy()

    return ErrorOnlyTransport


def _before_send(event, hint):
    prepared = hint.get("_noquitlingo_prepared_error")
    if not isinstance(prepared, _PreparedError) or event.get("type") is not None:
        return None
    # Rebuild rather than redact an SDK event. SDK-added contexts, server name,
    # modules, requests, locals, breadcrumbs and future fields cannot pass through.
    return {
        **prepared.payload,
        "event_id": event["event_id"],
        "timestamp": event["timestamp"],
        "platform": "python",
        "level": "error",
    }


@asynccontextmanager
async def backend_sentry_lifespan(settings, *, transport=None):
    """Own the isolated SDK client; never bind it to Sentry's global scopes."""
    global _reporter
    previous = _reporter
    active = None
    config = _configuration(settings)
    if config is not None:
        dsn, environment, release, key, identity_scope = config
        try:
            from sentry_sdk import Client

            client = Client(
                dsn=dsn,
                environment=environment,
                release=release,
                server_name="",
                default_integrations=False,
                auto_enabling_integrations=False,
                integrations=[],
                send_default_pii=False,
                max_request_body_size="never",
                include_local_variables=False,
                include_source_context=False,
                attach_stacktrace=False,
                max_breadcrumbs=0,
                traces_sample_rate=None,
                propagate_traces=False,
                trace_propagation_targets=[],
                profiles_sample_rate=0.0,
                profile_session_sample_rate=0.0,
                auto_session_tracking=False,
                enable_logs=False,
                enable_backpressure_handling=False,
                enable_db_query_source=False,
                enable_http_request_source=False,
                send_client_reports=False,
                spotlight=False,
                debug=False,
                transport_queue_size=100,
                shutdown_timeout=2,
                before_send=_before_send,
                before_send_transaction=lambda _event, _hint: None,
                before_send_log=lambda _event, _hint: None,
                # SDK 2.73 ignores enable_metrics=False. Drop before batching,
                # and retain the transport-level non-error product deny above.
                before_send_metric=lambda _event, _hint: None,
                transport=_error_only_transport(transport),
            )
            active = _Reporter(
                client, environment, release, key, identity_scope, uuid4().hex
            )
        except Exception:
            # Do not let SDK setup failure take down the product or print a DSN.
            pass
        if active is None:
            logger.warning(
                "Backend Sentry initialization failed; local diagnostics remain available"
            )
    _reporter = active
    try:
        yield
    finally:
        _reporter = previous
        if active is not None:
            try:
                await asyncio.to_thread(active.client.close, timeout=2)
            except Exception:
                # Error reporting must never replace the application's failure.
                pass


def bind_sentry_account(account_key: str) -> None:
    """Called only after authentication. Never keep a raw account ID in SDK state."""
    reporter = _reporter
    scope = _SCOPE.get()
    if reporter is None or not reporter.identity_key or scope is None:
        return
    if not account_key or account_key.startswith("local:"):
        return
    digest = hmac.new(
        reporter.identity_key,
        _PURPOSE + reporter.identity_scope + b"\0" + account_key.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    scope.setdefault("state", {})["_sentry_account"] = "sentry-" + digest


def _chain(exc: BaseException) -> list[BaseException]:
    pending = [exc]
    seen = set()
    result = []
    while pending and len(result) < 8:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        result.append(current)
        if isinstance(current, BaseExceptionGroup):
            pending.extend(reversed(current.exceptions[:8]))
        cause = current.__cause__
        if cause is None and not current.__suppress_context__:
            cause = current.__context__
        if cause is not None:
            pending.append(cause)
    return result


def _frames(exc: BaseException) -> list[dict[str, Any]]:
    frames: deque[dict[str, Any]] = deque(maxlen=40)
    traceback = exc.__traceback__
    walked = 0
    while traceback is not None and walked < 200:
        code = traceback.tb_frame.f_code
        walked += 1
        try:
            relative = Path(code.co_filename).resolve().relative_to(_ROOT)
        except (ValueError, OSError):
            relative = None
        # Only repository-owned Python code locations. No absolute filenames,
        # source lines, local variables, function arguments or external file paths.
        if relative is not None and relative.parts[0] in {"app", "scripts", "tests"}:
            filename = relative.as_posix()
            if re.fullmatch(r"[A-Za-z0-9_./-]{1,240}\.py", filename):
                frame = {
                    "filename": filename,
                    "lineno": traceback.tb_lineno,
                    "in_app": True,
                }
                if _SYMBOL.fullmatch(code.co_name):
                    frame["function"] = code.co_name
                frames.append(frame)
        traceback = traceback.tb_next
    return list(frames)


def capture_backend_exception(exc: BaseException, *, scope=None) -> str | None:
    reporter = _reporter
    if reporter is None:
        return None
    if isinstance(exc, (asyncio.CancelledError, ClientDisconnect, WebSocketDisconnect)):
        return None
    if isinstance(exc, HTTPException) and (
        exc.status_code < 500 or getattr(exc, "expected", False)
    ):
        return None
    try:
        scope = scope if scope is not None else _SCOPE.get()
        request_generation = None
        if scope is not None:
            request_generation = scope.setdefault(
                "_sentry_error_generation", uuid4().hex
            )
        marker = (reporter.generation, request_generation)
        chain = _chain(exc)
        if any(getattr(item, _MARKER, None) == marker for item in chain):
            return None
        values = []
        for item in reversed(chain):
            name = type(item).__name__
            value = {"type": name if _SYMBOL.fullmatch(name) else "Exception"}
            frames = _frames(item)
            if frames:
                value["stacktrace"] = {"frames": frames}
            # Exception text/args/notes/SQL/provider details are never inspected.
            values.append(value)
        payload = {
            "environment": reporter.environment,
            "release": reporter.release,
            "exception": {"values": values},
            "tags": {"component": "backend"},
        }
        if scope is not None:
            route = getattr(scope.get("route"), "path", None)
            if isinstance(route, str) and _ROUTE.fullmatch(route):
                payload["tags"]["route"] = route
            method = scope.get("method")
            if method in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}:
                payload["tags"]["method"] = method
            state = scope.get("state", {})
            request_id = state.get("request_id")
            if isinstance(request_id, str) and re.fullmatch(
                r"[a-f0-9]{16}", request_id
            ):
                payload["tags"]["request_id"] = request_id
            account = state.get("_sentry_account")
            if isinstance(account, str) and _ACCOUNT.fullmatch(account):
                payload["user"] = {"id": account}
        # Do not use capture_exception(): it extracts messages, source and locals.
        # No Scope or raw exception/request/attachment is supplied to the SDK.
        event_id = reporter.client.capture_event(
            {}, hint={"_noquitlingo_prepared_error": _PreparedError(payload)}
        )
        if event_id:
            for item in chain:
                setattr(item, _MARKER, marker)
        return event_id
    except Exception:
        return None


class BackendSentryMiddleware:
    """Catch unhandled HTTP/WebSocket errors; preserve response and propagation."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if _reporter is None or scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        token = _SCOPE.set(scope)
        try:
            await self.app(scope, receive, send)
        except Exception as exc:
            capture_backend_exception(exc, scope=scope)
            raise
        finally:
            _SCOPE.reset(token)
