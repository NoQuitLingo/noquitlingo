from __future__ import annotations

import logging
import re
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

_DISCOVERY_ARTWORK_PATH = "/api/podcast/discovery/artwork"
_PRIVATE_AUTH_PATHS = ("/api/auth/social/", "/api/auth/extension/")
_FILTER_MARKER = "_noquitlingo_sensitive_query_filter"
_DICTIONARY_SELECTION_PATH = re.compile(
    r"^(/api/dictionary/sources/(?:lookup|[^/]+/(?:lookup|html)))/"
)


def redact_sensitive_access_path(path_with_query: str) -> str:
    """Redact capabilities and selected text from application request logs."""

    # Match before URL parsing: a decoded ASGI word may itself contain '?' or
    # '#'. Drop the complete remainder, including optional query parameters.
    selection = _DICTIONARY_SELECTION_PATH.match(path_with_query)
    if selection:
        return f"{selection.group(1)}/<redacted>"

    try:
        parts = urlsplit(path_with_query)
    except ValueError:
        return path_with_query
    if parts.path.startswith("/api/auth/extension/devices/"):
        return "/api/auth/extension/devices/{id}"
    if parts.path.startswith(_PRIVATE_AUTH_PATHS):
        # Never log provider callbacks or misplaced pairing credentials.
        return parts.path
    if parts.path != _DISCOVERY_ARTWORK_PATH or not parts.query:
        return path_with_query

    pairs = parse_qsl(parts.query, keep_blank_values=True)
    if not any(key.lower() == "token" for key, _value in pairs):
        return path_with_query
    redacted_query = [
        (key, "<redacted>") if key.lower() == "token" else (key, value)
        for key, value in pairs
    ]
    return urlunsplit(
        (
            parts.scheme,
            parts.netloc,
            parts.path,
            urlencode(redacted_query),
            parts.fragment,
        )
    )


def redact_sensitive_validation_errors(
    path: str,
    errors: list[dict],
) -> list[dict]:
    """Remove a rejected capability from FastAPI validation log details."""

    if path.startswith(_PRIVATE_AUTH_PATHS) or path in {
        "/api/auth/account-deletion",
        "/api/auth/register",
    }:
        return [
            {key: value for key, value in error.items() if key not in {"input", "ctx"}}
            for error in errors
        ]
    if path != _DISCOVERY_ARTWORK_PATH:
        return errors

    redacted_errors: list[dict] = []
    for error in errors:
        location = error.get("loc")
        if (
            isinstance(location, (list, tuple))
            and len(location) >= 2
            and location[0] == "query"
            and str(location[1]).lower() == "token"
        ):
            error = {**error, "input": "<redacted>"}
        redacted_errors.append(error)
    return redacted_errors


class SensitiveQueryAccessLogFilter(logging.Filter):
    """Rewrite Uvicorn's path argument before any access handler formats it."""

    _noquitlingo_sensitive_query_filter = True

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str):
            updated_args = list(args)
            updated_args[2] = redact_sensitive_access_path(args[2])
            record.args = tuple(updated_args)
        return True


def install_sensitive_query_access_log_filter() -> None:
    access_logger = logging.getLogger("uvicorn.access")
    if any(getattr(item, _FILTER_MARKER, False) for item in access_logger.filters):
        return
    access_logger.addFilter(SensitiveQueryAccessLogFilter())
