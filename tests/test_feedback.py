import asyncio
import io
import json
from types import SimpleNamespace
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncByteStream, AsyncClient, MockTransport, Response
from PIL import Image, PngImagePlugin
from pydantic import SecretStr
import pytest
from starlette.responses import JSONResponse

from app.api.routers.core.feedback import router
from app.api.security.auth_deps import get_current_user
from app.services.core import feedback
from app.services.core.observability import ApplicationError


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setattr(feedback.settings, "FEEDBACK_ENABLED", True)
    monkeypatch.setattr(feedback.settings, "USAGE_ENFORCEMENT", "self_hosted")
    monkeypatch.setattr(feedback.settings, "LUMORALINGO_EMBEDDED_BACKEND", False)
    monkeypatch.setattr(
        feedback.settings, "FEEDBACK_RELAY_URL", "https://feedback.example/v1/feedback"
    )
    monkeypatch.setattr(
        feedback.settings,
        "FEEDBACK_RELAY_SECRET",
        SecretStr("test-only-relay-credential-at-least-32-characters"),
    )
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        user_id=42, is_verified=False
    )

    @app.exception_handler(ApplicationError)
    async def handle(_request, exc):
        return JSONResponse({"code": exc.code}, status_code=exc.status_code)

    return app


def screenshot():
    output = io.BytesIO()
    info = PngImagePlugin.PngInfo()
    info.add_text("Private", "do-not-forward-metadata")
    with Image.new("RGB", (18, 12), "red") as image:
        image.save(output, "PNG", pnginfo=info)
    return output.getvalue()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "usage_mode,with_image", [("on", False), ("self_hosted", True)]
)
async def test_feedback_relay_injects_verified_identity_and_strips_image_metadata(
    configured, monkeypatch, usage_mode, with_image
):
    from starlette.requests import Request

    monkeypatch.setattr(feedback.settings, "USAGE_ENFORCEMENT", usage_mode)
    receipt = str(uuid4())
    calls = []

    async def upstream(request):
        assert request.headers["Authorization"] == (
            "Bearer test-only-relay-credential-at-least-32-characters"
        )
        raw = await request.aread()

        async def receive():
            return {"type": "http.request", "body": raw, "more_body": False}

        parsed = Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/",
                "headers": [(key.lower(), value) for key, value in request.headers.raw],
            },
            receive,
        )
        async with parsed.form() as form:
            assert form["user_id"] == "42"
            assert form["message"] == "The controls overlap"
            assert json.loads(form["context"])["platform"] == "web"
            uploads = form.getlist("screenshots")
            assert len(uploads) == int(with_image)
            if uploads:
                image_bytes = await uploads[0].read()
                assert uploads[0].content_type == "image/webp"
                assert b"do-not-forward-metadata" not in image_bytes
                with Image.open(io.BytesIO(image_bytes)) as image:
                    assert image.size == (18, 12)
        calls.append(request)
        return Response(201, json={"id": receipt, "received": True})

    original = AsyncClient
    monkeypatch.setattr(
        feedback.httpx,
        "AsyncHTTPTransport",
        lambda **_kwargs: MockTransport(upstream),
    )
    async with original(
        transport=ASGITransport(app=configured), base_url="http://local"
    ) as client:
        capability = await client.get("/api/feedback/capability")
        assert capability.status_code == 200
        assert capability.json()["enabled"] is True
        assert (
            "test-only-relay-credential-at-least-32-characters" not in capability.text
        )
        files = [
            ("message", (None, "  The controls overlap  ")),
            ("context", (None, '{"platform":"web"}')),
        ]
        if with_image:
            files.append(
                ("screenshots", ("private-name.png", screenshot(), "image/png"))
            )
        response = await client.post(
            "/api/feedback", headers={"Idempotency-Key": str(uuid4())}, files=files
        )
    assert response.status_code == 201
    assert response.json() == {"id": receipt, "received": True}
    assert len(calls) == 1
    assert response.headers["cache-control"] == "private, no-store"


@pytest.mark.asyncio
async def test_feedback_requires_explicit_flag_and_account(configured, monkeypatch):
    def unexpected(**_kwargs):
        pytest.fail("Disabled or unauthenticated feedback must not reach the relay")

    monkeypatch.setattr(feedback.httpx, "AsyncClient", unexpected)
    async with AsyncClient(
        transport=ASGITransport(app=configured), base_url="http://local"
    ) as client:
        monkeypatch.setattr(feedback.settings, "FEEDBACK_ENABLED", False)
        assert (await client.get("/api/feedback/capability")).json()["enabled"] is False
        assert (
            await client.post(
                "/api/feedback",
                headers={"Idempotency-Key": str(uuid4())},
                files={"message": (None, "hello")},
            )
        ).status_code == 404
        monkeypatch.setattr(feedback.settings, "FEEDBACK_ENABLED", True)
        configured.dependency_overrides[get_current_user] = lambda: None
        assert (await client.get("/api/feedback/capability")).status_code == 401
        assert (
            await client.post(
                "/api/feedback",
                headers={"Idempotency-Key": str(uuid4())},
                files={"message": (None, "hello")},
            )
        ).status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "setting,value",
    [
        ("LUMORALINGO_EMBEDDED_BACKEND", True),
        ("FEEDBACK_RELAY_URL", ""),
        ("FEEDBACK_RELAY_SECRET", SecretStr("")),
    ],
    ids=["embedded", "missing-relay-url", "missing-relay-credential"],
)
async def test_feedback_retains_runtime_guards(configured, monkeypatch, setting, value):
    def unexpected(**_kwargs):
        pytest.fail("Feedback without required runtime configuration must not forward")

    monkeypatch.setattr(feedback.settings, setting, value)
    monkeypatch.setattr(feedback.httpx, "AsyncClient", unexpected)
    async with AsyncClient(
        transport=ASGITransport(app=configured), base_url="http://local"
    ) as client:
        assert (await client.get("/api/feedback/capability")).json()["enabled"] is False
        response = await client.post(
            "/api/feedback",
            headers={"Idempotency-Key": str(uuid4())},
            files={"message": (None, "hello")},
        )
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fields",
    [
        [("message", (None, "   "))],
        [("message", (None, "\ufeff \ufeff"))],
        [("message", (None, "🙂" * 2501))],
        [
            ("message", (None, "hello")),
            ("context", (None, json.dumps({"os_version": "🙂" * 65}))),
        ],
        [("message", (None, "hello")), ("user_id", (None, "999"))],
        [
            ("message", (None, "hello")),
            ("context", (None, '{"access_token":"private"}')),
        ],
        [
            ("message", (None, "hello")),
            ("screenshots", ("fake.png", b"not-an-image", "image/png")),
        ],
        [("message", (None, "hello"))]
        + [("screenshots", ("a.png", b"x", "image/png"))] * 4,
    ],
)
async def test_feedback_invalid_inputs_never_forward(configured, monkeypatch, fields):
    def unexpected(**_kwargs):
        pytest.fail("Invalid uploads must not reach Cloudflare")

    original = AsyncClient
    monkeypatch.setattr(feedback.httpx, "AsyncClient", unexpected)
    async with original(
        transport=ASGITransport(app=configured), base_url="http://local"
    ) as client:
        response = await client.post(
            "/api/feedback", headers={"Idempotency-Key": str(uuid4())}, files=fields
        )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_feedback_upstream_auth_failure_is_not_client_logout(
    configured, monkeypatch, caplog
):
    original = AsyncClient
    monkeypatch.setattr(
        feedback.httpx,
        "AsyncHTTPTransport",
        lambda **_kwargs: MockTransport(
            lambda _r: Response(401, text="private provider detail")
        ),
    )
    async with original(
        transport=ASGITransport(app=configured), base_url="http://local"
    ) as client:
        response = await client.post(
            "/api/feedback",
            headers={"Idempotency-Key": str(uuid4())},
            files={"message": (None, "hello")},
        )
    assert response.status_code == 503
    assert "Feedback relay failed (HTTP 401)" in caplog.text
    assert "private provider detail" not in response.text + caplog.text


@pytest.mark.asyncio
async def test_feedback_slow_upload_deadline_releases_capacity(configured, monkeypatch):
    class SlowBody(AsyncByteStream):
        async def __aiter__(self):
            yield b"partial private form"
            await asyncio.Event().wait()

    receipt = {"id": str(uuid4()), "received": True}
    original = AsyncClient
    monkeypatch.setattr(feedback, "MAX_RELAY_SECONDS", 0.01)
    monkeypatch.setattr(
        feedback.httpx,
        "AsyncHTTPTransport",
        lambda **_kwargs: MockTransport(lambda _r: Response(201, json=receipt)),
    )
    async with original(
        transport=ASGITransport(app=configured), base_url="http://local"
    ) as client:
        for _ in range(2):
            response = await client.post(
                "/api/feedback",
                headers={
                    "Idempotency-Key": str(uuid4()),
                    "Content-Type": "multipart/form-data; boundary=slow",
                },
                content=SlowBody(),
            )
            assert response.status_code == 503
        monkeypatch.setattr(feedback, "MAX_RELAY_SECONDS", 1)
        response = await client.post(
            "/api/feedback",
            headers={"Idempotency-Key": str(uuid4())},
            files={"message": (None, "capacity recovered")},
        )
    assert response.status_code == 201
    assert response.json() == receipt


def test_feedback_normalization_rejects_oversized_and_unsupported_inputs():
    with pytest.raises(ApplicationError):
        feedback.normalize_image(b"x" * (feedback.MAX_IMAGE_BYTES + 1), "image/png")
    with pytest.raises(ApplicationError):
        feedback.normalize_image(screenshot(), "image/svg+xml")
