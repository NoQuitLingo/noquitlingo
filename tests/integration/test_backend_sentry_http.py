from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
from contextlib import asynccontextmanager

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Request
from starlette.background import BackgroundTask
from starlette.responses import JSONResponse

from app import app_factory
from app.services.core import backend_sentry as reporting
from app.services.core.observability import ApplicationError, report_exception
from app.services.usage.runtime import bind_authenticated_account
from tests.helpers.sentry import MemorySentryTransport, sentry_settings

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]
PRIVATE = "PRIVATE_CONTENT_COOKIE_TOKEN_EMAIL_AUDIO"
KEY = "sentry-only-test-secret-key-32-bytes"


@pytest.fixture
def error_app():
    app = FastAPI()
    app_factory.register_exception_handlers(app)
    app_factory.register_request_duration_middleware(app)
    app.add_middleware(reporting.BackendSentryMiddleware)

    @app.post("/api/fail/{kind}/{private_value}")
    async def fail(kind: str, private_value: str, request: Request):
        # Synthetic already-authenticated subjects; no real login or database.
        subject = request.headers.get("x-test-account")
        if subject:
            bind_authenticated_account(subject)
        await asyncio.sleep(0)  # Interleave simultaneous request-local scopes.
        body = await request.body()
        if kind == "expected":
            raise HTTPException(403, detail=PRIVATE)
        if kind == "http":
            raise HTTPException(502, detail=PRIVATE)
        if kind == "application":
            raise ApplicationError(
                code="PROVIDER_FAILED",
                status_code=503,
                safe_message="Try again.",
                diagnostic_fields={"prompt": PRIVATE},
            )

        def explode():
            raise RuntimeError(f"{private_value}: {body!r}")

        if kind == "background":
            return JSONResponse({"ok": True}, background=BackgroundTask(explode))
        try:
            explode()
        except RuntimeError as exc:
            if kind == "caught":
                report_exception(
                    logging.getLogger(__name__),
                    PRIVATE,
                    exc,
                    fields={"prompt": PRIVATE},
                )
            raise

    @app.get("/api/typed/{count}")
    async def typed(count: int):
        return count

    return app


@pytest.mark.parametrize(
    "kind,status",
    [
        ("unhandled", 500),
        ("caught", 500),
        ("http", 502),
        ("application", 503),
        ("background", 200),
    ],
)
async def test_error_paths_report_once_without_request_or_content_data(
    error_app, kind, status
):
    transport = MemorySentryTransport()
    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=error_app, raise_app_exceptions=False),
            base_url="http://test",
        ) as client:
            response = await client.post(
                f"/api/fail/{kind}/{PRIVATE}?secret={PRIVATE}",
                headers={
                    "authorization": PRIVATE,
                    "cookie": f"private={PRIVATE}",
                    "x-request-id": PRIVATE,
                },
                content=PRIVATE,
            )
    assert response.status_code == status
    assert len(transport.events) == 1
    event = transport.events[0]
    assert event["tags"]["route"] == "/api/fail/{kind}/{private_value}"
    assert event["tags"]["request_id"] == response.headers["x-request-id"]
    assert "user" not in event
    expected_type = {"http": "HTTPException", "application": "ApplicationError"}.get(
        kind, "RuntimeError"
    )
    assert [value["type"] for value in event["exception"]["values"]] == [expected_type]
    assert PRIVATE not in b"".join(transport.wires).decode()


async def test_expected_http_and_validation_errors_are_not_reported(error_app):
    transport = MemorySentryTransport()
    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=error_app, raise_app_exceptions=False),
            base_url="http://test",
        ) as client:
            assert (
                await client.post(f"/api/fail/expected/{PRIVATE}")
            ).status_code == 403
            assert (await client.get(f"/api/typed/{PRIVATE}")).status_code == 422
            assert (await client.get(f"/unknown/{PRIVATE}")).status_code == 404
    assert transport.envelopes == []


@pytest.mark.parametrize("key", [KEY, "", "too-short"])
async def test_account_codes_are_opt_in_stable_and_isolated_between_requests(
    error_app, key
):
    transport = MemorySentryTransport()
    async with reporting.backend_sentry_lifespan(
        sentry_settings(SENTRY_PSEUDONYM_KEY=key), transport=transport
    ):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=error_app, raise_app_exceptions=False),
            base_url="http://test",
        ) as client:
            subjects = ["account-A", "account-B", "account-A", None]
            responses = await asyncio.gather(
                *[
                    client.post(
                        f"/api/fail/unhandled/{PRIVATE}",
                        headers={"x-test-account": subject} if subject else {},
                    )
                    for subject in subjects
                ]
            )
    assert len(transport.events) == 4
    events = {event["tags"]["request_id"]: event for event in transport.events}
    for response, subject in zip(responses, subjects, strict=True):
        event = events[response.headers["x-request-id"]]
        assert response.status_code == 500
        if key == KEY and subject:
            expected = hmac.new(
                KEY.encode(),
                b"lumoralingo:sentry:account:v1\0staging\0sentry.example.invalid\0"
                + b"443\0/1\0"
                + subject.encode(),
                hashlib.sha256,
            ).hexdigest()
            assert event["user"] == {"id": "sentry-" + expected}
        else:
            assert "user" not in event
    wire = b"".join(transport.wires).decode()
    assert "account-A" not in wire and "account-B" not in wire
    assert KEY not in wire and PRIVATE not in wire


async def test_startup_failure_is_reported_and_sdk_client_is_closed(monkeypatch):
    transport = MemorySentryTransport()
    original = RuntimeError(PRIVATE)

    @asynccontextmanager
    async def broken_startup(_app):
        raise original
        yield  # pragma: no cover

    monkeypatch.setattr(app_factory, "_owned_application_lifespan", broken_startup)
    monkeypatch.setattr(
        app_factory,
        "backend_sentry_lifespan",
        lambda _settings: reporting.backend_sentry_lifespan(
            sentry_settings(), transport=transport
        ),
    )
    with pytest.raises(RuntimeError) as raised:
        async with app_factory.lifespan(FastAPI()):
            pytest.fail("Startup unexpectedly succeeded")
    assert raised.value is original
    assert len(transport.events) == 1
    assert transport.closed
    assert reporting.capture_backend_exception(ValueError()) is None
    assert PRIVATE not in b"".join(transport.wires).decode()


async def test_account_code_changes_with_environment_and_destination_not_release(
    error_app,
):
    codes = []
    configurations = [
        {},
        {"SENTRY_RELEASE": "backend@new-release"},
        {"SENTRY_ENVIRONMENT": "development"},
        {"SENTRY_DSN": "https://public@sentry.example.invalid/2"},
    ]
    for overrides in configurations:
        transport = MemorySentryTransport()
        async with reporting.backend_sentry_lifespan(
            sentry_settings(SENTRY_PSEUDONYM_KEY=KEY, **overrides), transport=transport
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(
                    app=error_app, raise_app_exceptions=False
                ),
                base_url="http://test",
            ) as client:
                assert (
                    await client.post(
                        f"/api/fail/unhandled/{PRIVATE}",
                        headers={"x-test-account": "same-account"},
                    )
                ).status_code == 500
        codes.append(transport.events[0]["user"]["id"])
    assert codes[0] == codes[1]
    assert len({codes[0], codes[2], codes[3]}) == 3


async def test_detached_and_caught_periodic_background_errors_are_reported(monkeypatch):
    transport = MemorySentryTransport()
    original = RuntimeError(PRIVATE)

    async def broken_job():
        raise original

    async with reporting.backend_sentry_lifespan(
        sentry_settings(), transport=transport
    ):
        task = asyncio.create_task(broken_job())
        with pytest.raises(RuntimeError):
            await task
        app_factory._report_background_task_failure(task)
        assert reporting.capture_backend_exception(original) is None
        sleeps = 0

        async def bounded_sleep(_delay):
            nonlocal sleeps
            sleeps += 1
            if sleeps > 1:
                raise asyncio.CancelledError()

        async def broken_sweep():
            raise ValueError(PRIVATE)

        with monkeypatch.context() as patch:
            patch.setattr(app_factory.asyncio, "sleep", bounded_sleep)
            patch.setattr(app_factory, "_run_cache_sweep_once", broken_sweep)
            with pytest.raises(asyncio.CancelledError):
                await app_factory._run_cache_sweep_periodically()
    assert [event["exception"]["values"][-1]["type"] for event in transport.events] == [
        "RuntimeError",
        "ValueError",
    ]
    assert PRIVATE not in b"".join(transport.wires).decode()
