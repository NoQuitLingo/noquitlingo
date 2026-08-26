from datetime import timedelta

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import app_factory
from app.api.routers.core import verify
from app.api.security.auth_deps import get_current_user
from app.services.core.auth import create_access_token


def _build_app(monkeypatch) -> FastAPI:
    app = FastAPI()
    app.include_router(verify.router)
    app_factory.register_remote_log_route(app)

    monkeypatch.setattr(app_factory.settings, "DEBUG_PUBLIC_HEALTH", False)
    monkeypatch.setattr(app_factory.settings, "DEBUG_PUBLIC_LOG_INGEST", False)
    monkeypatch.setattr(app_factory.settings, "LOG_INGEST_ALLOWED_ORIGINS", [])

    return app


def _sample_log_payload() -> dict:
    return {
        "level": "info",
        "message": "client ping",
        "category": "general",
    }


def test_verify_health_requires_auth_in_production(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")
    app = _build_app(monkeypatch)
    client = TestClient(app)

    response = client.get("/api/verify/health")

    assert response.status_code == 401


def test_verify_health_can_be_public_in_debug(monkeypatch):
    monkeypatch.setenv("DEBUG", "true")
    app = _build_app(monkeypatch)
    monkeypatch.setattr(app_factory.settings, "DEBUG_PUBLIC_HEALTH", True)
    app.dependency_overrides[get_current_user] = lambda: None
    client = TestClient(app)

    response = client.get("/api/verify/health")

    assert response.status_code == 200


def test_remote_log_requires_auth_or_origin_policy(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")
    app = _build_app(monkeypatch)
    client = TestClient(app)

    response = client.post("/api/logs", json=_sample_log_payload())

    assert response.status_code == 403


def test_remote_log_allows_explicit_origin_allowlist(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")
    app = _build_app(monkeypatch)
    monkeypatch.setattr(
        app_factory.settings,
        "LOG_INGEST_ALLOWED_ORIGINS",
        ["https://allowed.example.com"],
    )
    client = TestClient(app)

    response = client.post(
        "/api/logs",
        json=_sample_log_payload(),
        headers={"origin": "https://allowed.example.com"},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_remote_log_allows_loopback_cross_origin_in_local_dev(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")
    app = _build_app(monkeypatch)
    client = TestClient(app, base_url="http://127.0.0.1:8000")

    response = client.post(
        "/api/logs",
        json=_sample_log_payload(),
        headers={"origin": "http://localhost:5173"},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_remote_log_allows_loopback_without_origin(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")
    app = _build_app(monkeypatch)
    client = TestClient(
        app,
        base_url="http://127.0.0.1:8000",
        client=("127.0.0.1", 50000),
    )

    response = client.post(
        "/api/logs",
        json=_sample_log_payload(),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_remote_log_allows_ipv4_mapped_loopback_without_origin(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")
    app = _build_app(monkeypatch)
    client = TestClient(
        app,
        base_url="http://127.0.0.1:8000",
        client=("::ffff:127.0.0.1", 50000),
    )

    response = client.post(
        "/api/logs",
        json=_sample_log_payload(),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_remote_log_allows_local_origin_when_base_is_unspecified(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")
    app = _build_app(monkeypatch)
    client = TestClient(app, base_url="http://0.0.0.0:8000")

    response = client.post(
        "/api/logs",
        json=_sample_log_payload(),
        headers={"origin": "http://localhost:5173"},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_remote_log_allows_authenticated_request(monkeypatch):
    monkeypatch.setenv("DEBUG", "false")

    async def authenticate_token(*_args, **_kwargs):
        return type("AuthenticatedUser", (), {"id": 1})()

    monkeypatch.setattr(app_factory, "authenticate_token", authenticate_token)
    app = _build_app(monkeypatch)
    client = TestClient(app)

    token, _ = create_access_token(
        {
            "sub": "1",
            "email": "user@example.com",
            "role": "user",
        },
        expires_delta=timedelta(minutes=5),
    )

    response = client.post(
        "/api/logs",
        json=_sample_log_payload(),
        headers={"authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
