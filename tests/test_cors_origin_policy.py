import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import app_factory


def _build_app(monkeypatch, *, debug: str, allowed_origins: list[str], allow_all: bool):
    app = FastAPI()
    monkeypatch.setattr(app_factory.settings, "DEBUG", debug.lower() == "true")
    monkeypatch.setattr(app_factory.settings, "CORS_ALLOW_ALL", allow_all)
    monkeypatch.setattr(app_factory.settings, "CORS_ALLOWED_ORIGINS", allowed_origins)
    app_factory.configure_cors(app)

    @app.get("/health")
    async def health():
        return {"ok": True}

    return app


def _preflight(
    client: TestClient,
    origin: str,
    request_headers: str = "content-type",
    request_method: str = "GET",
):
    return client.options(
        "/health",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": request_method,
            "Access-Control-Request-Headers": request_headers,
        },
    )


def test_custom_cors_allowlist_applied(monkeypatch):
    app = _build_app(
        monkeypatch,
        debug="false",
        allowed_origins=["https://demo.example.com/"],
        allow_all=False,
    )
    client = TestClient(app)

    response = _preflight(client, "https://demo.example.com")

    assert response.status_code == 200
    assert (
        response.headers.get("access-control-allow-origin")
        == "https://demo.example.com"
    )


@pytest.mark.parametrize("method", ["HEAD", "GET"])
def test_pdf_document_preflight_allows_authenticated_head_and_range(
    monkeypatch, method
):
    origin = "http://192.168.0.101:5173"
    app = _build_app(
        monkeypatch,
        debug="false",
        allowed_origins=[origin],
        allow_all=False,
    )
    client = TestClient(app)

    response = client.options(
        "/api/content/asset",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": method,
            "Access-Control-Request-Headers": "authorization,range",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin
    assert method in response.headers["access-control-allow-methods"].split(", ")
    assert {"authorization", "range"} <= {
        value.strip().lower()
        for value in response.headers["access-control-allow-headers"].split(",")
    }


@pytest.mark.parametrize("method", ["GET", "HEAD"])
def test_custom_cors_allowlist_blocks_other_origins(monkeypatch, method):
    app = _build_app(
        monkeypatch,
        debug="false",
        allowed_origins=["https://demo.example.com"],
        allow_all=False,
    )
    client = TestClient(app)

    response = _preflight(
        client, "https://not-allowed.example.com", request_method=method
    )

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers


def test_cors_does_not_allow_arbitrary_methods(monkeypatch):
    origin = "https://demo.example.com"
    app = _build_app(
        monkeypatch, debug="false", allowed_origins=[origin], allow_all=False
    )
    response = _preflight(TestClient(app), origin, request_method="TRACE")

    assert response.status_code == 400
    assert "TRACE" not in response.headers["access-control-allow-methods"]


def test_debug_mode_includes_local_dev_origins(monkeypatch):
    app = _build_app(
        monkeypatch,
        debug="true",
        allowed_origins=[],
        allow_all=False,
    )
    client = TestClient(app)

    response = _preflight(client, "http://localhost:5173")

    assert response.status_code == 200
    assert (
        response.headers.get("access-control-allow-origin") == "http://localhost:5173"
    )


def test_debug_mode_includes_loopback_vite_origin_for_transcription_preflight(
    monkeypatch,
):
    app = _build_app(
        monkeypatch,
        debug="true",
        allowed_origins=[],
        allow_all=False,
    )
    client = TestClient(app)

    response = _preflight(
        client,
        "http://127.0.0.1:5173",
        request_headers="content-type,x-api-key",
    )

    assert response.status_code == 200
    assert (
        response.headers.get("access-control-allow-origin") == "http://127.0.0.1:5173"
    )


def test_production_without_allowlist_blocks_cross_origin(monkeypatch):
    app = _build_app(
        monkeypatch,
        debug="false",
        allowed_origins=[],
        allow_all=False,
    )
    client = TestClient(app)

    response = _preflight(client, "http://localhost:5173")

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers
