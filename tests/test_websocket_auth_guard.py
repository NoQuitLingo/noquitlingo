from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api.routers.aui import aui_websocket
from app.api.routers.voice_interfaces import realtime_conversation
from app.api.routers.voice_interfaces.deepgram import router as deepgram_router
from app.api.security import websocket_auth


@pytest.fixture
def client(monkeypatch) -> TestClient:
    app = FastAPI()
    app.include_router(realtime_conversation.router)
    app.include_router(aui_websocket.router)
    app.include_router(deepgram_router)

    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "CORS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", True)

    with TestClient(app) as test_client:
        yield test_client


def _mock_valid_token(monkeypatch):
    async def authenticate_token(*_args, **_kwargs):
        return SimpleNamespace(id=1)

    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate_token)


def _mock_invalid_token(monkeypatch):
    async def authenticate_token(*_args, **_kwargs):
        return None

    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate_token)


@pytest.mark.parametrize(
    "path",
    [
        "/api/voice/conversation/ws",
        "/api/voice-lab/deepgram/live-stt?model=nova-3",
        "/api/aui/ws/ping",
    ],
)
def test_ws_rejects_missing_token(client: TestClient, monkeypatch, path: str):
    _mock_valid_token(monkeypatch)

    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect(path):
            pass

    assert exc_info.value.code == 4401


def test_ws_rejects_invalid_token(client: TestClient, monkeypatch):
    _mock_invalid_token(monkeypatch)

    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect("/api/aui/ws/ping?token=bad-token"):
            pass

    assert exc_info.value.code == 4401


def test_ws_rejects_disallowed_origin(client: TestClient, monkeypatch):
    _mock_valid_token(monkeypatch)
    monkeypatch.setattr(
        websocket_auth.settings,
        "WS_ALLOWED_ORIGINS",
        ["https://allowed.example.com"],
    )
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", False)

    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect(
            "/api/aui/ws/ping?token=ok",
            headers={"origin": "https://blocked.example.com"},
        ):
            pass

    assert exc_info.value.code == 4403


def test_ws_allows_backend_origin_sent_by_native_client(
    client: TestClient, monkeypatch
):
    _mock_valid_token(monkeypatch)
    monkeypatch.setattr(
        websocket_auth.settings,
        "WS_ALLOWED_ORIGINS",
        ["https://web.example.com"],
    )
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", False)

    with client.websocket_connect(
        "/api/aui/ws/ping?token=ok",
        headers={"origin": "http://testserver"},
    ) as websocket:
        payload = websocket.receive_json()

    assert payload["type"] == "pong"
    assert payload["user_id"] == "1"


def test_ws_allows_configured_origin_with_valid_token(client: TestClient, monkeypatch):
    _mock_valid_token(monkeypatch)
    monkeypatch.setattr(
        websocket_auth.settings,
        "WS_ALLOWED_ORIGINS",
        ["https://allowed.example.com"],
    )
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", False)

    with client.websocket_connect(
        "/api/aui/ws/ping?token=ok",
        headers={"origin": "https://allowed.example.com"},
    ) as websocket:
        payload = websocket.receive_json()

    assert payload["type"] == "pong"
    assert payload["user_id"] == "1"
