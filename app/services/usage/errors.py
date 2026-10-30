"""Preserve the existing safe error envelope in SSE and WebSocket payloads."""

from app.services.core.observability import ApplicationError, get_request_id


def usage_error_event(error: ApplicationError) -> dict:
    return {
        "type": "error",
        "code": error.code,
        "message": error.safe_message,
        "params": dict(error.safe_params),
        "retryable": error.retryable,
        "request_id": get_request_id(),
    }
