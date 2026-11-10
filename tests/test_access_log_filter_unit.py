import logging

import pytest

from app.services.core.access_log_filter import (
    SensitiveQueryAccessLogFilter,
    install_sensitive_query_access_log_filter,
    redact_sensitive_access_path,
    redact_sensitive_validation_errors,
)


@pytest.mark.parametrize(
    "path",
    [
        "/api/dictionary/sources/lookup/private%20expression?source_id=free_dictionary",
        "/api/dictionary/sources/free_dictionary/lookup/private expression",
        "/api/dictionary/sources/local_dictionary/html/private?expression#tail",
    ],
)
def test_dictionary_request_logs_do_not_retain_the_selected_text(path):
    redacted = redact_sensitive_access_path(path)
    assert redacted.endswith("/<redacted>")
    assert "private" not in redacted
    assert "expression" not in redacted
    assert "?" not in redacted
    assert redact_sensitive_access_path("/api/dictionary/sources") == (
        "/api/dictionary/sources"
    )


def test_discovery_artwork_access_path_redacts_only_token_value():
    request_target = (
        "/api/podcast/discovery/artwork?token=capability-secret&diagnostic=kept"
    )

    redacted = redact_sensitive_access_path(request_target)

    assert "capability-secret" not in redacted
    assert "token=%3Credacted%3E" in redacted
    assert "diagnostic=kept" in redacted
    assert redact_sensitive_access_path("/api/podcast/proxy/image?token=legacy") == (
        "/api/podcast/proxy/image?token=legacy"
    )


def test_discovery_artwork_validation_error_redacts_token_input():
    errors = [
        {
            "type": "string_too_long",
            "loc": ("query", "token"),
            "input": "capability-secret",
        },
        {
            "type": "int_parsing",
            "loc": ("query", "diagnostic"),
            "input": "kept",
        },
    ]

    redacted = redact_sensitive_validation_errors(
        "/api/podcast/discovery/artwork",
        errors,
    )

    assert redacted[0]["input"] == "<redacted>"
    assert redacted[1]["input"] == "kept"
    assert errors[0]["input"] == "capability-secret"
    assert redact_sensitive_validation_errors("/api/other", errors) is errors


def test_uvicorn_access_filter_rewrites_request_target_argument():
    record = logging.LogRecord(
        name="uvicorn.access",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg='%s - "%s %s HTTP/%s" %d',
        args=(
            "127.0.0.1:1234",
            "GET",
            "/api/podcast/discovery/artwork?token=capability-secret",
            "1.1",
            200,
        ),
        exc_info=None,
    )

    assert SensitiveQueryAccessLogFilter().filter(record) is True

    rendered = record.getMessage()
    assert "capability-secret" not in rendered
    assert "/api/podcast/discovery/artwork?token=%3Credacted%3E" in rendered


def test_access_filter_installation_is_idempotent():
    logger = logging.getLogger("uvicorn.access")
    original_filters = list(logger.filters)
    for item in original_filters:
        logger.removeFilter(item)
    try:
        install_sensitive_query_access_log_filter()
        install_sensitive_query_access_log_filter()
        installed = [
            item
            for item in logger.filters
            if getattr(item, "_lumoralingo_sensitive_query_filter", False)
        ]
        assert len(installed) == 1
    finally:
        for item in list(logger.filters):
            logger.removeFilter(item)
        for item in original_filters:
            logger.addFilter(item)
