import logging

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app import app_factory
from app.services.core.observability import ApplicationError, StructuredJsonFormatter


pytestmark = pytest.mark.integration


def test_request_context_correlates_application_error_and_duration(caplog):
    app = FastAPI()
    app_factory.register_exception_handlers(app)
    app_factory.register_request_duration_middleware(app)

    @app.get("/api/fail/{private_value}")
    async def fail(private_value: str):
        _ = private_value
        try:
            raise ValueError("upstream payload was invalid")
        except ValueError as exc:
            raise ApplicationError(
                code="PROVIDER_OUTPUT_INVALID",
                status_code=503,
                safe_message="The provider returned an invalid response.",
                retryable=True,
                diagnostic_fields={"provider": "example"},
            ) from exc

    caplog.set_level(logging.INFO)
    response = TestClient(app, raise_server_exceptions=False).get(
        "/api/fail/private-learning-title"
    )

    request_id = response.headers["x-request-id"]
    assert len(request_id) == 16
    assert response.status_code == 503
    assert response.json()["request_id"] == request_id
    assert response.json()["error"] == "provider.output.invalid"
    assert response.json()["message"] == "The provider returned an invalid response."
    assert response.json()["params"] == {}
    assert response.json()["retryable"] is True

    application_errors = [
        record
        for record in caplog.records
        if getattr(record, "event", None) == "http.application_error"
    ]
    durations = [
        record
        for record in caplog.records
        if getattr(record, "event", None) == "http.request.completed"
    ]
    assert len(application_errors) == 1
    assert application_errors[0].request_id == request_id
    assert application_errors[0].request_path == "/api/fail/{private_value}"
    assert application_errors[0].exc_info is not None
    assert len(durations) == 1
    assert durations[0].request_id == request_id
    assert durations[0].request_path == "/api/fail/{private_value}"
    assert durations[0].diagnostic_fields["status_code"] == 503


def test_handled_http_500_hides_internal_detail_and_logs_traceback(caplog):
    app = FastAPI()
    app_factory.register_exception_handlers(app)
    app_factory.register_request_duration_middleware(app)

    @app.get("/api/http-500")
    async def http_500():
        raise HTTPException(status_code=500, detail="database password=secret")

    caplog.set_level(logging.INFO)
    response = TestClient(app, raise_server_exceptions=False).get("/api/http-500")

    assert response.status_code == 500
    assert response.json()["message"] == (
        "The service could not complete this request. Try again later."
    )
    assert response.json()["params"] == {}
    assert response.json()["retryable"] is True
    assert "database password" not in response.text
    assert "secret" not in response.text
    records = [
        record
        for record in caplog.records
        if getattr(record, "event", None) == "http.handled_server_error"
    ]
    assert len(records) == 1
    assert records[0].exc_info is not None
    assert records[0].request_id == response.headers["x-request-id"]


def test_unhandled_500_rebinds_request_context_for_response_and_log(caplog):
    app = FastAPI()
    app_factory.register_exception_handlers(app)
    app_factory.register_request_duration_middleware(app)

    @app.get("/api/unhandled/{private_value}")
    async def unhandled(private_value: str):
        raise RuntimeError(f"provider rejected {private_value} token=provider-secret")

    caplog.set_level(logging.INFO)
    response = TestClient(app, raise_server_exceptions=False).get(
        "/api/unhandled/private-learning-title"
    )

    request_id = response.headers["x-request-id"]
    assert response.status_code == 500
    assert response.json()["request_id"] == request_id
    assert response.json()["message"] == (
        "The service could not complete this request. Try again later."
    )

    records = [
        record
        for record in caplog.records
        if getattr(record, "event", None) == "http.unhandled_exception"
    ]
    assert len(records) == 1
    assert records[0].request_id == request_id
    assert records[0].request_path == "/api/unhandled/{private_value}"
    rendered = StructuredJsonFormatter().format(records[0])
    assert "private-learning-title" in rendered
    assert "provider-secret" not in rendered
    assert "token=<redacted>" in rendered
