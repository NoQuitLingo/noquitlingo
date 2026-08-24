from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api.deps.auth import get_current_user_id
from app.api.routers.voice_interfaces import interactive_synthesis as router_module
from app.api.security import websocket_auth
from app.config import Settings
from app.services.voice.speech_synthesis.interactive.configured import (
    QWEN_PROFILE_ID,
    create_interactive_tts_profile_resolver,
)


@pytest.fixture
def app(monkeypatch):
    application = FastAPI()
    application.include_router(router_module.router)
    application.dependency_overrides[get_current_user_id] = lambda: "user-1"
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "CORS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", True)
    return application


def test_profile_catalog_is_authenticated_and_contains_no_provider_secrets(
    app, monkeypatch
):
    resolver = create_interactive_tts_profile_resolver(
        Settings(
            _env_file=None,
            INTERACTIVE_TTS_ENABLED_PROVIDERS="qwen",
            INTERACTIVE_TTS_DEFAULT_PROFILE_ID=QWEN_PROFILE_ID,
            DASHSCOPE_API_KEY="dash-secret",
        )
    )
    monkeypatch.setattr(
        router_module,
        "get_interactive_tts_profile_resolver",
        lambda: resolver,
    )

    with TestClient(app) as client:
        response = client.get("/api/voice/synthesis/interactive/profiles")

    assert response.status_code == 200
    assert response.json() == {
        "protocol_version": 1,
        "default_profile_id": QWEN_PROFILE_ID,
        "profiles": [
            {
                "id": QWEN_PROFILE_ID,
                "display_name": "Qwen Realtime",
                "locale": "en-US",
                "voice_display_name": "Warm tutor",
            }
        ],
        "audio": {
            "encoding": "pcm_s16le",
            "sample_rate_hz": 24000,
            "channels": 1,
        },
    }
    assert "dash-secret" not in response.text
    assert "workspace" not in response.text.lower()


class StubInteractiveModule:
    def __init__(self):
        self.user_ids = []

    async def run(self, connection, *, user_id):
        self.user_ids.append(user_id)
        await connection.send_json({"type": "stub.ready", "user_id": user_id})
        await connection.close()


def test_interactive_websocket_requires_access_token(app, monkeypatch):
    async def authenticate_token(*_args, **_kwargs):
        return SimpleNamespace(id=1)

    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate_token)

    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect("/api/voice/synthesis/interactive/ws"):
                pass

    assert exc_info.value.code == 4401


def test_interactive_websocket_authenticates_before_running_module(app, monkeypatch):
    stub = StubInteractiveModule()
    monkeypatch.setattr(router_module, "get_interactive_tts_module", lambda: stub)

    async def authenticate_token(*_args, **_kwargs):
        return SimpleNamespace(id=42)

    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate_token)

    with TestClient(app) as client:
        with client.websocket_connect(
            "/api/voice/synthesis/interactive/ws?token=valid-token"
        ) as websocket:
            assert websocket.receive_json() == {
                "type": "stub.ready",
                "user_id": "42",
            }

    assert stub.user_ids == ["42"]


def test_interactive_websocket_rejects_disallowed_browser_origin(app, monkeypatch):
    async def authenticate_token(*_args, **_kwargs):
        return SimpleNamespace(id=42)

    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate_token)
    monkeypatch.setattr(
        websocket_auth.settings,
        "WS_ALLOWED_ORIGINS",
        ["https://allowed.example.com"],
    )
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", False)

    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect(
                "/api/voice/synthesis/interactive/ws?token=valid-token",
                headers={"origin": "https://blocked.example.com"},
            ):
                pass

    assert exc_info.value.code == 4403
