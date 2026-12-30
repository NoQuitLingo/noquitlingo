from __future__ import annotations

import asyncio
import logging
import sys
from types import SimpleNamespace

import pytest
import sentry_sdk
from pydantic import SecretStr
from starlette.exceptions import HTTPException
from starlette.requests import ClientDisconnect
from starlette.websockets import WebSocketDisconnect

from app.services.core import backend_sentry as reporting
from app.services.core.observability import report_exception
from tests.helpers.sentry import MemorySentryTransport, sentry_settings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "overrides",
    [
        {"SENTRY_ENABLED": False},
        {"NOQUITLINGO_LOCAL_DATABASE_PATH": "/private/local.sqlite"},
        {"NOQUITLINGO_LOCAL_PROFILE_ID": "local-profile"},
        {"NOQUITLINGO_EMBEDDED_BACKEND": True},
        {"SENTRY_DSN": SecretStr("")},
        {"SENTRY_DSN": SecretStr("http://public@sentry.example.invalid/1")},
        {"SENTRY_ENVIRONMENT": "unknown"},
        {"SENTRY_RELEASE": ""},
    ],
)
async def test_disabled_or_incomplete_configuration_never_constructs_sdk(
    monkeypatch, overrides
):
    def forbidden_client(**_kwargs):
        pytest.fail("Disabled configuration constructed a Sentry client")

    monkeypatch.setattr(sentry_sdk, "Client", forbidden_client)
    async with reporting.backend_sentry_lifespan(sentry_settings(**overrides)):
        assert reporting.capture_backend_exception(RuntimeError("private")) is None


@pytest.mark.asyncio
async def test_frozen_backend_cannot_enable_reporting(monkeypatch):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(
        sentry_sdk, "Client", lambda **_kwargs: pytest.fail("frozen SDK")
    )
    async with reporting.backend_sentry_lifespan(sentry_settings()):
        assert reporting.capture_backend_exception(RuntimeError()) is None


@pytest.mark.asyncio
async def test_real_sdk_envelope_contains_only_prepared_metadata():
    transport = MemorySentryTransport()
    private = "PRIVATE_LEARNING_TEXT_EMAIL_COOKIE_TOKEN_SQL_AUDIO"
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/content/" + private,
        "query_string": ("token=" + private).encode(),
        "headers": [(b"authorization", private.encode())],
        "client": ("192.0.2.99", 1234),
        "route": SimpleNamespace(path="/content/{content_id}"),
        "state": {"request_id": "0123456789abcdef", "arbitrary_private_data": private},
    }
    with sentry_sdk.isolation_scope() as ambient:
        ambient.set_user({"email": private, "ip_address": "192.0.2.99"})
        ambient.set_context("private", {"text": private})
        ambient.add_breadcrumb({"message": private})
        async with reporting.backend_sentry_lifespan(
            sentry_settings(), transport=transport
        ):
            client = reporting._reporter.client
            assert sentry_sdk.get_client() is not client
            assert not sentry_sdk.get_client().is_active()
            assert client.integrations == {}
            for option in (
                "enable_logs",
                "auto_session_tracking",
                "propagate_traces",
                "send_client_reports",
                "include_local_variables",
                "include_source_context",
                "send_default_pii",
            ):
                assert client.options[option] is False
            assert client.options["traces_sample_rate"] is None
            try:
                try:
                    raise ValueError(private)
                except ValueError as cause:
                    raise RuntimeError(private) from cause
            except RuntimeError as exc:
                exc.add_note(private)
                assert reporting.capture_backend_exception(exc, scope=scope)
            # Even direct arbitrary SDK captures do not bypass our boundary.
            assert client.capture_event({"message": private, "request": scope}) is None
            assert (
                client.capture_event({"type": "transaction", "transaction": private})
                is None
            )
    assert len(transport.events) == 1
    event = transport.events[0]
    assert set(event) == {
        "event_id",
        "timestamp",
        "platform",
        "level",
        "environment",
        "release",
        "exception",
        "tags",
    }
    assert event["environment"] == "staging"
    assert event["release"] == "backend@0123456789abcdef"
    assert event["tags"] == {
        "component": "backend",
        "route": "/content/{content_id}",
        "method": "POST",
        "request_id": "0123456789abcdef",
    }
    assert [item["type"] for item in event["exception"]["values"]] == [
        "ValueError",
        "RuntimeError",
    ]
    for value in event["exception"]["values"]:
        assert set(value) == {"type", "stacktrace"}
        for frame in value["stacktrace"]["frames"]:
            assert set(frame) <= {"filename", "lineno", "function", "in_app"}
            assert frame["filename"].startswith("tests/")
    wire = b"".join(transport.wires).decode()
    assert private not in wire
    assert "192.0.2.99" not in wire
    assert "server_name" not in wire
    assert all(
        item.type == "event"
        for envelope in transport.envelopes
        for item in envelope.items
    )


@pytest.mark.asyncio
async def test_expected_failures_and_warning_reports_stay_local():
    transport = MemorySentryTransport()
    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        for exc in (
            HTTPException(403),
            ClientDisconnect(),
            WebSocketDisconnect(),
            asyncio.CancelledError(),
        ):
            assert reporting.capture_backend_exception(exc) is None
        report_exception(
            logging.getLogger(__name__),
            "expected",
            ValueError("private"),
            level=logging.WARNING,
        )
    assert transport.envelopes == []


@pytest.mark.asyncio
async def test_caught_chain_is_reported_once_but_reused_exception_in_new_request_is_not_lost():
    transport = MemorySentryTransport()
    original = ValueError("private")
    wrapper = RuntimeError("private wrapper")
    wrapper.__cause__ = original
    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        first = {"type": "http"}
        assert reporting.capture_backend_exception(original, scope=first)
        assert reporting.capture_backend_exception(wrapper, scope=first) is None
        assert reporting.capture_backend_exception(original, scope={"type": "http"})
    assert len(transport.events) == 2


@pytest.mark.asyncio
async def test_sdk_setup_and_transport_failures_do_not_replace_application_errors(
    monkeypatch, caplog
):
    private = "PRIVATE_DSN_OR_TRANSPORT_ERROR"

    def failed_setup(**_kwargs):
        raise RuntimeError(private)

    with monkeypatch.context() as patch:
        patch.setattr(sentry_sdk, "Client", failed_setup)
        async with reporting.backend_sentry_lifespan(sentry_settings()):
            assert (
                reporting.capture_backend_exception(ValueError("application error"))
                is None
            )
    assert private not in caplog.text

    class BrokenTransport(MemorySentryTransport):
        def capture_envelope(self, _envelope):
            raise RuntimeError(private)

    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=BrokenTransport()
    ):
        assert (
            reporting.capture_backend_exception(ValueError("application error")) is None
        )


@pytest.mark.asyncio
async def test_websocket_boundary_captures_errors_but_preserves_the_original_exception():
    transport = MemorySentryTransport()
    original = ValueError("private WebSocket message")

    async def broken_app(scope, receive, send):
        raise original

    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        with pytest.raises(ValueError) as raised:
            await reporting.BackendSentryMiddleware(broken_app)(
                {"type": "websocket"}, None, None
            )
        assert raised.value is original
    assert len(transport.events) == 1
    assert transport.events[0]["tags"] == {"component": "backend"}


@pytest.mark.parametrize("value", ["", "invalid", None])
def test_invalid_reporting_toggles_fail_closed_during_settings_construction(value):
    settings = sentry_settings(SENTRY_ENABLED=value)
    assert settings.SENTRY_ENABLED is False
    assert (
        sentry_settings(
            NOQUITLINGO_EMBEDDED_BACKEND="invalid"
        ).NOQUITLINGO_EMBEDDED_BACKEND
        is True
    )


@pytest.mark.asyncio
async def test_missing_sdk_does_not_stop_application_lifespan(monkeypatch):
    import builtins

    original_import = builtins.__import__

    def missing_sdk(name, *args, **kwargs):
        if name == "sentry_sdk":
            raise ImportError("SDK unavailable")
        return original_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", missing_sdk)
    async with reporting.backend_sentry_lifespan(sentry_settings()):
        assert reporting.capture_backend_exception(ValueError()) is None


@pytest.mark.asyncio
async def test_metrics_sessions_and_attachments_cannot_cross_error_only_transport():
    from sentry_sdk import metrics
    from sentry_sdk.envelope import Envelope, Item
    from sentry_sdk.session import Session

    transport = MemorySentryTransport()
    private = "PRIVATE_METRIC_SESSION_ATTACHMENT"
    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        client = reporting._reporter.client
        with sentry_sdk.isolation_scope() as sdk_scope:
            sdk_scope.set_client(client)
            metrics.count(private, 1, attributes={"private": private})
        client.capture_session(Session(release="test", user={"email": private}))
        for kind in (
            "log",
            "trace_metric",
            "span",
            "profile",
            "attachment",
            "check_in",
            "client_report",
        ):
            client.transport.capture_envelope(
                Envelope(items=[Item(payload=private.encode(), type=kind)])
            )
        assert reporting.capture_backend_exception(ValueError(private))
    assert len(transport.events) == 1
    assert all(
        item.type == "event"
        for envelope in transport.envelopes
        for item in envelope.items
    )
    assert private not in b"".join(transport.wires).decode()


@pytest.mark.asyncio
async def test_runtime_release_is_used_when_no_manual_label_is_configured():
    transport = MemorySentryTransport()
    async with reporting.backend_sentry_lifespan(
        sentry_settings(SENTRY_RELEASE="", RELEASE_VERSION="v0.6.60"),
        transport=transport,
    ):
        assert reporting.capture_backend_exception(ValueError())
    assert transport.events[0]["release"] == "v0.6.60"


@pytest.mark.asyncio
async def test_expected_unavailable_feature_is_not_confused_with_an_outage():
    from app.services.usage.service import usage_error

    transport = MemorySentryTransport()
    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        expected = usage_error(
            "temporarily_unavailable", feature="text_ai", expected=True
        )
        outage = usage_error("temporarily_unavailable", feature="text_ai")
        assert reporting.capture_backend_exception(expected) is None
        assert reporting.capture_backend_exception(outage)
    assert len(transport.events) == 1
