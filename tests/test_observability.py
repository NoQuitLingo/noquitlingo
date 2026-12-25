from __future__ import annotations

import json
import logging
from contextlib import contextmanager
from collections.abc import Iterator

from app.services.core.observability import (
    ApplicationError,
    RecentBackendErrorHandler,
    SafeConsoleFormatter,
    StructuredJsonFormatter,
    bind_request_context,
    configure_backend_logging,
    fingerprint_text,
    get_recent_backend_errors,
    log_event,
    redact_log_text,
    report_exception,
    reset_request_context,
)


def _record(*, fields: dict | None = None) -> logging.LogRecord:
    record = logging.LogRecord(
        name="app.test",
        level=logging.ERROR,
        pathname=__file__,
        lineno=10,
        msg="provider request failed token=raw-secret",
        args=(),
        exc_info=None,
    )
    record.event = "provider.request_failed"
    record.diagnostic_fields = fields or {}
    return record


@contextmanager
def _capture_records(logger_name: str) -> Iterator[list[logging.LogRecord]]:
    logger = logging.getLogger(logger_name)
    captured: list[logging.LogRecord] = []

    class _Capture(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            captured.append(record)

    handler = _Capture()
    original_propagate = logger.propagate
    logger.addHandler(handler)
    logger.propagate = False
    try:
        yield captured
    finally:
        logger.removeHandler(handler)
        logger.propagate = original_propagate


def test_structured_formatter_includes_context_and_only_redacts_credentials() -> None:
    token = bind_request_context(
        request_id="request-123",
        method="POST",
        path="/api/example",
    )
    try:
        payload = json.loads(
            StructuredJsonFormatter().format(
                _record(
                    fields={
                        "provider": "deepseek",
                        "api_key": "secret-key",
                        "openai_api_key": "another-secret-key",
                        "accessToken": "camel-secret-key",
                        "token_count": 160,
                        "max_tokens": 160,
                        "prompt": "private learning content",
                        "prompt_chars": 24,
                        "sentence_hash": "abc123",
                        "nested": {"Authorization": "Bearer hidden"},
                    }
                )
            )
        )
    finally:
        reset_request_context(token)

    assert payload["event"] == "provider.request_failed"
    assert payload["schema_version"] == 1
    assert payload["service"]["name"] == "noquitlingo-backend"
    assert payload["process"]["pid"]
    assert payload["request_id"] == "request-123"
    assert payload["http"]["method"] == "POST"
    assert payload["http"]["path"] == "/api/example"
    assert payload["fields"]["provider"] == "deepseek"
    assert payload["fields"]["api_key"] == "<redacted>"
    assert payload["fields"]["openai_api_key"] == "<redacted>"
    assert payload["fields"]["accessToken"] == "<redacted>"
    assert payload["fields"]["token_count"] == 160
    assert payload["fields"]["max_tokens"] == 160
    assert payload["fields"]["prompt"] == "private learning content"
    assert payload["fields"]["prompt_chars"] == 24
    assert payload["fields"]["sentence_hash"] == "abc123"
    assert payload["fields"]["nested"]["Authorization"] == "<redacted>"
    assert "raw-secret" not in payload["message"]


def test_structured_formatter_adds_fallback_event() -> None:
    record = _record()
    del record.event
    payload = json.loads(StructuredJsonFormatter().format(record))

    assert payload["event"] == "log.record"


def test_log_text_redaction_preserves_values_but_removes_credentials() -> None:
    rendered = redact_log_text(
        "sentence=keep this api_key='key-secret' "
        "Authorization: Bearer bearer-secret "
        "database=postgres://db-user:db-password@postgres/app"
    )

    assert "sentence=keep this" in rendered
    assert "key-secret" not in rendered
    assert "bearer-secret" not in rendered
    assert "db-user" not in rendered
    assert "db-password" not in rendered


def test_uvicorn_access_arguments_are_rendered() -> None:
    record = logging.LogRecord(
        name="uvicorn.access",
        level=logging.INFO,
        pathname=__file__,
        lineno=10,
        msg='%s - "%s %s HTTP/%s" %d',
        args=("127.0.0.1:1234", "GET", "/readyz", "1.1", 200),
        exc_info=None,
    )

    rendered = StructuredJsonFormatter().format(record)

    assert '127.0.0.1:1234 - \\"GET /readyz HTTP/1.1\\" 200' in rendered
    assert "arguments omitted" not in rendered


def test_legacy_log_arguments_are_rendered_with_credentials_redacted() -> None:
    record = logging.LogRecord(
        name="app.test",
        level=logging.ERROR,
        pathname=__file__,
        lineno=10,
        msg="WSD error for '%s' token=%s",
        args=("private-learner-word", "provider-secret"),
        exc_info=None,
    )

    rendered = StructuredJsonFormatter().format(record)

    assert "private-learner-word" in rendered
    assert "provider-secret" not in rendered
    assert "token=<redacted>" in rendered


def test_report_exception_preserves_chain_and_application_error_fields() -> None:
    logger = logging.getLogger("app.test.observability")
    with _capture_records(logger.name) as captured:
        try:
            raise ValueError(
                "raw private sentence from provider api_key=provider-secret"
            )
        except ValueError as cause:
            error = ApplicationError(
                code="COLLOCATION_OUTPUT_INVALID",
                status_code=503,
                safe_message="Collocation detection is temporarily unavailable",
                retryable=True,
                diagnostic_fields={"rejection_reason": "unmatched_output"},
            )
            try:
                raise error from cause
            except ApplicationError as raised:
                report_exception(
                    logger,
                    "http.application_error",
                    raised,
                    fields={"route": "/api/example"},
                )

    assert len(captured) == 1
    record = captured[0]
    assert record.exc_info is not None
    assert record.event == "http.application_error"
    assert record.diagnostic_fields == {
        "rejection_reason": "unmatched_output",
        "route": "/api/example",
        "error_code": "collocation.output.invalid",
        "retryable": True,
        "status_code": 503,
    }
    rendered = StructuredJsonFormatter().format(record)
    assert "ValueError" in rendered
    assert "ApplicationError" in rendered
    assert "raw private sentence" in rendered
    assert "provider-secret" not in rendered
    assert "api_key=<redacted>" in rendered


def test_fingerprint_text_is_stable_without_exposing_content() -> None:
    first = fingerprint_text("private sentence")

    assert first == fingerprint_text("private sentence")
    assert first != fingerprint_text("another sentence")
    assert "private" not in first
    assert len(first) == 16


def test_warning_inside_except_automatically_captures_traceback() -> None:
    logger = logging.getLogger("app.test.implicit_exception")
    with _capture_records(logger.name) as captured:
        try:
            raise RuntimeError("private provider detail password=provider-secret")
        except RuntimeError as exc:
            logger.warning("provider call failed: %s", exc)

    assert len(captured) == 1
    assert captured[0].exc_info is not None
    assert captured[0].exception_capture == "active_context"
    rendered = StructuredJsonFormatter().format(captured[0])
    assert "RuntimeError" in rendered
    assert "private provider detail" in rendered
    assert "provider-secret" not in rendered
    console_rendered = SafeConsoleFormatter().format(captured[0])
    assert "RuntimeError" in console_rendered
    assert "private provider detail" in console_rendered
    assert "provider-secret" not in console_rendered


def test_structured_event_does_not_inherit_unrelated_active_exception() -> None:
    logger = logging.getLogger("app.test.event_without_exception")
    with _capture_records(logger.name) as captured:
        try:
            raise RuntimeError("handled elsewhere")
        except RuntimeError:
            log_event(
                logger,
                "http.request.completed",
                level=logging.WARNING,
                fields={"status_code": 500},
            )

    assert len(captured) == 1
    assert captured[0].exc_info is None


def test_recent_backend_error_signal_contains_only_safe_metadata() -> None:
    record = _record(fields={"prompt": "private content"})
    record.event = "test.recent_backend_error"
    record.request_id = "request-456"

    RecentBackendErrorHandler().emit(record)

    matches = [
        item
        for item in get_recent_backend_errors(seconds=60)
        if item["message"] == "test.recent_backend_error"
    ]
    assert len(matches) == 1
    assert matches[0]["source"] == "backend"
    assert "request-456" in matches[0]["data"]
    assert "private content" not in matches[0]["data"]


def test_backend_logging_routes_uvicorn_once_through_structured_handlers() -> None:
    root_logger = logging.getLogger()
    uvicorn_loggers = [
        logging.getLogger(name)
        for name in ("uvicorn", "uvicorn.error", "uvicorn.access")
    ]
    original_root_handlers = list(root_logger.handlers)
    original_root_level = root_logger.level
    original_uvicorn_state = [
        (list(logger.handlers), logger.propagate) for logger in uvicorn_loggers
    ]

    try:
        root_logger.handlers = []
        for logger in uvicorn_loggers:
            logger.handlers = [logging.StreamHandler()]
            logger.propagate = False

        configure_backend_logging(log_format="json", log_level="INFO")
        configure_backend_logging(log_format="json", log_level="INFO")

        assert (
            sum(
                isinstance(handler.formatter, StructuredJsonFormatter)
                for handler in root_logger.handlers
            )
            == 1
        )
        assert (
            sum(
                isinstance(handler, RecentBackendErrorHandler)
                for handler in root_logger.handlers
            )
            == 1
        )
        assert all(not logger.handlers for logger in uvicorn_loggers)
        assert all(logger.propagate for logger in uvicorn_loggers)
    finally:
        root_logger.handlers = original_root_handlers
        root_logger.setLevel(original_root_level)
        for logger, (handlers, propagate) in zip(
            uvicorn_loggers,
            original_uvicorn_state,
            strict=True,
        ):
            logger.handlers = handlers
            logger.propagate = propagate


def test_late_sdk_diagnostics_cannot_bypass_content_policy_on_owned_handlers() -> None:
    selection = "synthetic private SDK selection sentinel"
    for name, level in (
        ("openai._base_client", logging.DEBUG),
        ("httpx", logging.INFO),
        ("httpcore.http11", logging.DEBUG),
    ):
        logger = logging.getLogger(name)
        original_level = logger.level
        try:
            # Model SDK environment setup after application configuration. Its
            # own handler must be safe without an application-only formatter.
            logger.setLevel(logging.DEBUG)
            with _capture_records(name) as captured:
                try:
                    raise RuntimeError(selection)
                except RuntimeError:
                    logger.log(
                        level,
                        "Request options: %s",
                        {
                            "json_data": {"messages": [{"content": selection}]},
                            "url": f"https://dictionary.invalid/{selection}",
                        },
                        exc_info=True,
                    )
            assert captured
            for formatter in (
                logging.Formatter("%(message)s"),
                SafeConsoleFormatter(),
                StructuredJsonFormatter(),
            ):
                assert selection not in "\n".join(
                    formatter.format(record) for record in captured
                )
        finally:
            logger.setLevel(original_level)
