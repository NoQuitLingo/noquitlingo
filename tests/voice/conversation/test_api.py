from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers.voice_interfaces import realtime_conversation
from app.api.security import websocket_auth


class FakeConversationModule:
    def __init__(self):
        self.user_ids = []

    async def run(self, connection, *, user_id):
        self.user_ids.append(user_id)
        await connection.send_json({"type": "fake.ready"})
        await connection.close()


@pytest.fixture
def client(monkeypatch):
    app = FastAPI()
    app.include_router(realtime_conversation.router)
    module = FakeConversationModule()
    monkeypatch.setattr(
        realtime_conversation,
        "conversation_module_factory",
        lambda: module,
    )

    async def authenticate_token(*_args, **_kwargs):
        return SimpleNamespace(id="user-1")

    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate_token)
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "CORS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", True)
    with TestClient(app) as test_client:
        yield test_client, module


def test_router_exposes_only_the_protocol_v1_conversation_entrypoint():
    paths = {route.path for route in realtime_conversation.router.routes}

    assert "/api/voice/conversation/ws" in paths
    assert "/ws/voice" not in paths
    assert "/api/voice/token" not in paths


def test_canonical_conversation_route_is_authenticated_and_delegated(client):
    test_client, module = client

    with test_client.websocket_connect(
        "/api/voice/conversation/ws?token=valid"
    ) as websocket:
        assert websocket.receive_json() == {"type": "fake.ready"}

    assert module.user_ids == ["user-1"]
