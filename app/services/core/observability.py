"""Request correlation, safe structured logs, and stable application errors."""

from __future__ import annotations

import contextvars
import hashlib
import json
import logging
import os
import re
import sys
import traceback
import uuid
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from threading import RLock
from typing import Any, Mapping


_REQUEST_CONTEXT: contextvars.ContextVar[RequestContext | None]
_REQUEST_CONTEXT = contextvars.ContextVar("lumoralingo_request_context", default=None)
_SUPPRESS_IMPLICIT_EXCEPTION: contextvars.ContextVar[bool]
_SUPPRESS_IMPLICIT_EXCEPTION = contextvars.ContextVar(
    "lumoralingo_suppress_implicit_exception",
    default=False,
)

_SENSITIVE_FIELD_PATTERN = re.compile(
    r"(?:api[_-]?key|token|secret|password|authorization|cookie|credential)",
    re.IGNORECASE,
)
_CONTENT_FIELD_PATTERN = re.compile(
    r"(?:^|_)(?:content|prompt|messages?|transcript|sentence|text|"
    r"request(?:_body)?|response(?:_body)?|audio)(?:_|$)",
    re.IGNORECASE,
)
_SAFE_CONTENT_METADATA_SUFFIXES = (
    "_bytes",
    "_chars",
    "_count",
    "_hash",
    "_id",
    "_length",
    "_sha256",
    "_status",
    "_type",
    "_version",
)
_SECRET_ASSIGNMENT_PATTERN = re.compile(
    r"\b(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|"
    r"password|authorization|cookie)\b(\s*[=:]\s*)([^\s,;]+)",
    re.IGNORECASE,
)
_BEARER_PATTERN = re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]+", re.IGNORECASE)
_URL_CREDENTIAL_PATTERN = re.compile(r"(://)[^\s/@:]+:[^\s/@]+@")
_QUOTED_VALUE_PATTERN = re.compile(r"(['\"])(?:(?!\1).)*\1")
_IDENTIFIER_ASSIGNMENT_PATTERN = re.compile(
    r"\b(?:user|session|book|episode|source|content)_id\s*[=:]\s*[^\s,;]+",
    re.IGNORECASE,
)
_LOG_RECORD_FACTORY_MARKER = "_lumoralingo_request_context_factory"
_HANDLER_MARKER = "_lumoralingo_structured_handler"
_RECENT_ERROR_HANDLER_MARKER = "_lumoralingo_recent_error_handler"
_MAX_FIELD_DEPTH = 5
_MAX_FIELD_ITEMS = 50
_MAX_FIELD_TEXT = 1_000
_MAX_MESSAGE_TEXT = 4_000
_MAX_STACK_TEXT = 32_000
_MAX_RECENT_BACKEND_ERRORS = 500
_RECENT_BACKEND_ERRORS: deque[tuple[float, dict[str, Any]]] = deque(
    maxlen=_MAX_RECENT_BACKEND_ERRORS
)
_RECENT_BACKEND_ERRORS_LOCK = RLock()


@dataclass(frozen=True, slots=True)
class RequestContext:
    request_id: str
    method: str
    path: str
    scope: Mapping[str, Any] | None = None

    def resolved_path(self) -> str:
        route = self.scope.get("route") if self.scope is not None else None
        route_path = getattr(route, "path", None)
        if route_path:
            return str(route_path)
        if self.scope is None:
            return self.path
        return "<unresolved>"


class ApplicationError(RuntimeError):
    """Internal failure with one stable, safe HTTP representation."""

    def __init__(
        self,
        *,
        code: str,
        status_code: int,
        safe_message: str,
        retryable: bool = False,
        diagnostic_fields: Mapping[str, Any] | None = None,
        safe_detail: Any | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        normalized_code = re.sub(r"[^A-Z0-9_]+", "_", str(code).upper()).strip("_")
        self.code = normalized_code or "APPLICATION_ERROR"
        self.status_code = int(status_code)
        self.safe_message = str(safe_message)
        self.retryable = bool(retryable)
        self.diagnostic_fields = dict(diagnostic_fields or {})
        self.safe_detail = safe_detail
        self.headers = {str(key): str(value) for key, value in (headers or {}).items()}
        super().__init__(self.safe_message)


def new_request_id() -> str:
    return uuid.uuid4().hex[:16]


def bind_request_context(
    *,
    request_id: str,
    method: str,
    path: str,
    scope: Mapping[str, Any] | None = None,
) -> contextvars.Token[RequestContext | None]:
    return _REQUEST_CONTEXT.set(
        RequestContext(
            request_id=str(request_id),
            method=str(method),
            path=str(path),
            scope=scope,
        )
    )


def reset_request_context(token: contextvars.Token[RequestContext | None]) -> None:
    _REQUEST_CONTEXT.reset(token)


def get_request_context() -> RequestContext | None:
    return _REQUEST_CONTEXT.get()


def get_request_id(default: str | None = None) -> str | None:
    context = get_request_context()
    return context.request_id if context is not None else default


def fingerprint_text(value: str) -> str:
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()[:16]


def redact_log_text(
    value: Any,
    *,
    max_chars: int = _MAX_FIELD_TEXT,
    redact_values: bool = False,
) -> str:
    text = str(value)
    text = _BEARER_PATTERN.sub(r"\1<redacted>", text)
    text = _URL_CREDENTIAL_PATTERN.sub(r"\1<redacted>@", text)
    text = _SECRET_ASSIGNMENT_PATTERN.sub(r"\1\2<redacted>", text)
    if redact_values:
        text = _QUOTED_VALUE_PATTERN.sub("'<redacted>'", text)
        text = _IDENTIFIER_ASSIGNMENT_PATTERN.sub("identifier=<redacted>", text)
    if len(text) > max_chars:
        return f"{text[: max_chars - 3]}..."
    return text


def _field_must_be_redacted(key: str) -> bool:
    normalized = key.strip().lower()
    if _SENSITIVE_FIELD_PATTERN.search(normalized):
        return True
    if _CONTENT_FIELD_PATTERN.search(normalized):
        return not normalized.endswith(_SAFE_CONTENT_METADATA_SUFFIXES)
    return False


def _sanitize_log_value(value: Any, *, depth: int) -> Any:
    if depth > _MAX_FIELD_DEPTH:
        return "<max-depth>"
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return redact_log_text(value)
    if isinstance(value, bytes):
        return f"<bytes:{len(value)}>"
    if isinstance(value, Mapping):
        return sanitize_log_fields(value, _depth=depth + 1)
    if isinstance(value, (list, tuple, set, frozenset)):
        items = list(value)
        sanitized = [
            _sanitize_log_value(item, depth=depth + 1)
            for item in items[:_MAX_FIELD_ITEMS]
        ]
        if len(items) > _MAX_FIELD_ITEMS:
            sanitized.append(f"<{len(items) - _MAX_FIELD_ITEMS} more>")
        return sanitized
    return redact_log_text(value)


def sanitize_log_fields(
    fields: Mapping[str, Any] | None,
    *,
    _depth: int = 0,
) -> dict[str, Any]:
    if not fields:
        return {}
    sanitized: dict[str, Any] = {}
    for raw_key, value in list(fields.items())[:_MAX_FIELD_ITEMS]:
        key = str(raw_key)
        sanitized[key] = (
            "<redacted>"
            if _field_must_be_redacted(key)
            else _sanitize_log_value(value, depth=_depth)
        )
    if len(fields) > _MAX_FIELD_ITEMS:
        sanitized["_truncated_fields"] = len(fields) - _MAX_FIELD_ITEMS
    return sanitized


def _exception_chain(exc: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        if current.__cause__ is not None:
            current = current.__cause__
        elif not current.__suppress_context__:
            current = current.__context__
        else:
            current = None
    return chain


def _safe_exception_stack(exc: BaseException) -> str:
    """Render traceback locations and chain types without exception messages."""

    lines: list[str] = []
    for index, current in enumerate(_exception_chain(exc)):
        relation = "exception" if index == 0 else "caused_by"
        type_name = f"{type(current).__module__}.{type(current).__name__}"
        lines.append(f"{relation}: {type_name}")
        for frame in traceback.extract_tb(current.__traceback__):
            lines.append(
                f'  File "{frame.filename}", line {frame.lineno}, in {frame.name}'
            )
    return redact_log_text("\n".join(lines), max_chars=_MAX_STACK_TEXT)


def _safe_exception_payload(exc: BaseException) -> dict[str, Any]:
    raw_message = str(exc)
    diagnostics: dict[str, Any] = {}
    for attribute in ("status_code", "code", "errno", "winerror"):
        value = getattr(exc, attribute, None)
        if value is not None and isinstance(value, (str, int, float, bool)):
            diagnostics[attribute] = value
    original = getattr(exc, "orig", None)
    database_diagnostic = getattr(original, "diag", None)
    for attribute in ("sqlstate", "constraint_name"):
        value = getattr(database_diagnostic, attribute, None)
        if value:
            diagnostics[attribute] = str(value)
    payload: dict[str, Any] = {
        "type": type(exc).__name__,
        "message_hash": fingerprint_text(raw_message),
        "message_chars": len(raw_message),
        "stack": _safe_exception_stack(exc),
        "chain": [
            {
                "type": type(item).__name__,
                "message_hash": fingerprint_text(str(item)),
                "message_chars": len(str(item)),
            }
            for item in _exception_chain(exc)
        ],
    }
    if diagnostics:
        payload["diagnostics"] = sanitize_log_fields(diagnostics)
    if isinstance(exc, ApplicationError):
        payload["message"] = redact_log_text(
            exc.safe_message,
            max_chars=_MAX_MESSAGE_TEXT,
        )
    return payload


def _safe_record_message(record: logging.LogRecord) -> str:
    # %-style arguments frequently contain user/provider values. Keep the stable
    # template; callers needing safe values should migrate them to structured
    # diagnostic fields.
    message = str(record.msg)
    if record.args:
        message = f"{message} [arguments omitted]"
    if record.exc_info and record.exc_info[1] is not None:
        exception = record.exc_info[1]
        raw_exception_message = str(exception)
        if raw_exception_message:
            message = message.replace(
                raw_exception_message,
                f"<{type(exception).__name__} message redacted>",
            )
    return redact_log_text(
        message,
        max_chars=_MAX_MESSAGE_TEXT,
        redact_values=True,
    )


def _install_log_record_factory() -> None:
    current_factory = logging.getLogRecordFactory()
    if getattr(current_factory, _LOG_RECORD_FACTORY_MARKER, False):
        return

    def request_context_factory(*args: Any, **kwargs: Any) -> logging.LogRecord:
        record = current_factory(*args, **kwargs)
        context = get_request_context()
        record.request_id = context.request_id if context is not None else None
        record.request_method = context.method if context is not None else None
        record.request_path = context.resolved_path() if context is not None else None
        if (
            record.levelno >= logging.WARNING
            and not record.exc_info
            and not _SUPPRESS_IMPLICIT_EXCEPTION.get()
        ):
            active_exception = sys.exc_info()
            if active_exception[0] is not None:
                record.exc_info = active_exception
                record.exception_capture = "active_context"
        return record

    setattr(request_context_factory, _LOG_RECORD_FACTORY_MARKER, True)
    logging.setLogRecordFactory(request_context_factory)


class StructuredJsonFormatter(logging.Formatter):
    """Stable JSON log envelope for production stdout."""

    def format(self, record: logging.LogRecord) -> str:
        context = get_request_context()
        request_id = getattr(record, "request_id", None)
        request_method = getattr(record, "request_method", None)
        request_path = getattr(record, "request_path", None)
        if context is not None:
            request_id = request_id or context.request_id
            request_method = request_method or context.method
            request_path = request_path or context.resolved_path()

        payload: dict[str, Any] = {
            "schema_version": 1,
            "timestamp": datetime.fromtimestamp(record.created, tz=timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "service": {
                key: value
                for key, value in {
                    "name": "lumoralingo-backend",
                    "version": os.getenv("RELEASE_VERSION"),
                }.items()
                if value
            },
            "process": {
                "pid": record.process,
                "name": record.processName,
                "thread": record.threadName,
            },
            "message": _safe_record_message(record),
            "source": {
                "module": record.module,
                "function": record.funcName,
                "line": record.lineno,
            },
        }
        event = getattr(record, "event", None)
        payload["event"] = str(
            event or ("exception.unclassified" if record.exc_info else "log.record")
        )
        if request_id:
            payload["request_id"] = str(request_id)
        if request_method or request_path:
            payload["http"] = {
                key: value
                for key, value in {
                    "method": request_method,
                    "path": request_path,
                }.items()
                if value
            }

        diagnostic_fields = sanitize_log_fields(
            getattr(record, "diagnostic_fields", None)
        )
        if diagnostic_fields:
            payload["fields"] = diagnostic_fields

        if record.exc_info and record.exc_info[0] is not None:
            exception = record.exc_info[1]
            if exception is not None:
                payload["exception"] = _safe_exception_payload(exception)
                capture = getattr(record, "exception_capture", None)
                if capture:
                    payload["exception"]["capture"] = str(capture)
        if record.stack_info:
            payload["stack_info"] = redact_log_text(
                record.stack_info, max_chars=_MAX_STACK_TEXT
            )
        return json.dumps(
            payload,
            ensure_ascii=False,
            separators=(",", ":"),
            default=str,
        )


class SafeConsoleFormatter(logging.Formatter):
    """Readable local output with the same exception privacy guarantees."""

    def format(self, record: logging.LogRecord) -> str:
        timestamp = datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(
            timespec="milliseconds"
        )
        event = str(
            getattr(record, "event", None)
            or ("exception.unclassified" if record.exc_info else "log.record")
        )
        request_id = getattr(record, "request_id", None) or "-"
        rendered = (
            f"{timestamp} {record.levelname} {record.name} "
            f"event={event} request_id={request_id} {_safe_record_message(record)}"
        )
        fields = sanitize_log_fields(getattr(record, "diagnostic_fields", None))
        if fields:
            rendered = f"{rendered} fields={json.dumps(fields, ensure_ascii=False)}"
        if record.exc_info and record.exc_info[1] is not None:
            rendered = f"{rendered}\n{_safe_exception_stack(record.exc_info[1])}"
        return rendered


class RecentBackendErrorHandler(logging.Handler):
    """Keep a bounded, privacy-safe health signal; stdout remains authoritative."""

    def emit(self, record: logging.LogRecord) -> None:
        try:
            event = str(
                getattr(record, "event", None)
                or ("exception.unclassified" if record.exc_info else "log.record")
            )
            request_id = getattr(record, "request_id", None)
            exception_type = (
                record.exc_info[0].__name__
                if record.exc_info and record.exc_info[0] is not None
                else None
            )
            details = {
                key: value
                for key, value in {
                    "event": event,
                    "logger": record.name,
                    "request_id": request_id,
                    "exception_type": exception_type,
                }.items()
                if value
            }
            entry = {
                "timestamp": datetime.fromtimestamp(
                    record.created, tz=timezone.utc
                ).isoformat(),
                "source": "backend",
                "level": "error" if record.levelno >= logging.ERROR else "warn",
                "category": event.split(".", 1)[0],
                "message": event,
                "data": json.dumps(details, ensure_ascii=False, separators=(",", ":")),
            }
            with _RECENT_BACKEND_ERRORS_LOCK:
                _RECENT_BACKEND_ERRORS.append((record.created, entry))
        except Exception:
            return


def get_recent_backend_errors(*, seconds: int = 60) -> list[dict[str, Any]]:
    cutoff = datetime.now(tz=timezone.utc).timestamp() - max(int(seconds), 0)
    with _RECENT_BACKEND_ERRORS_LOCK:
        return [
            dict(entry)
            for created, entry in _RECENT_BACKEND_ERRORS
            if created >= cutoff
        ]


def configure_backend_logging(*, log_format: str, log_level: str) -> None:
    """Install process-wide output, recent-error signal, and Uvicorn routing."""

    _install_log_record_factory()
    root_logger = logging.getLogger()
    normalized_level = str(log_level or "INFO").strip().upper()
    level = getattr(logging, normalized_level, logging.INFO)
    root_logger.setLevel(level)
    for logger_name in ("httpx", "httpcore"):
        logging.getLogger(logger_name).setLevel(logging.WARNING)

    existing = next(
        (
            handler
            for handler in root_logger.handlers
            if getattr(handler, _HANDLER_MARKER, False)
        ),
        None,
    )
    if existing is None:
        existing = logging.StreamHandler(sys.stdout)
        setattr(existing, _HANDLER_MARKER, True)
        root_logger.addHandler(existing)
    existing.setLevel(level)

    recent_error_handler = next(
        (
            handler
            for handler in root_logger.handlers
            if getattr(handler, _RECENT_ERROR_HANDLER_MARKER, False)
        ),
        None,
    )
    if recent_error_handler is None:
        recent_error_handler = RecentBackendErrorHandler(logging.WARNING)
        setattr(recent_error_handler, _RECENT_ERROR_HANDLER_MARKER, True)
        root_logger.addHandler(recent_error_handler)

    # Uvicorn installs dedicated plaintext handlers before importing the app.
    # Route those records through the same backend handler instead.
    for logger_name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        uvicorn_logger = logging.getLogger(logger_name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True

    if str(log_format or "console").strip().lower() == "json":
        existing.setFormatter(StructuredJsonFormatter())
    else:
        existing.setFormatter(SafeConsoleFormatter())


def log_event(
    logger: logging.Logger,
    event: str,
    *,
    level: int = logging.INFO,
    message: str | None = None,
    fields: Mapping[str, Any] | None = None,
) -> None:
    suppression_token = _SUPPRESS_IMPLICIT_EXCEPTION.set(True)
    try:
        logger.log(
            level,
            message or event,
            stacklevel=2,
            extra={
                "event": str(event),
                "diagnostic_fields": dict(fields or {}),
            },
        )
    finally:
        _SUPPRESS_IMPLICIT_EXCEPTION.reset(suppression_token)


def report_exception(
    logger: logging.Logger,
    event: str,
    exc: BaseException,
    *,
    level: int = logging.ERROR,
    message: str | None = None,
    fields: Mapping[str, Any] | None = None,
) -> None:
    diagnostic_fields: dict[str, Any] = {}
    exception_fields = getattr(exc, "diagnostic_fields", None)
    if isinstance(exception_fields, Mapping):
        diagnostic_fields.update(exception_fields)
    if fields:
        diagnostic_fields.update(fields)
    if isinstance(exc, ApplicationError):
        diagnostic_fields.update(
            {
                "error_code": exc.code,
                "retryable": exc.retryable,
                "status_code": exc.status_code,
            }
        )

    logger.log(
        level,
        message or event,
        exc_info=(type(exc), exc, exc.__traceback__),
        stacklevel=2,
        extra={
            "event": str(event),
            "diagnostic_fields": diagnostic_fields,
        },
    )


_install_log_record_factory()
