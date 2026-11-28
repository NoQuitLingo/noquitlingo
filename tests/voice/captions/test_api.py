from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps.auth import get_current_user_id
from app.api.routers.voice_interfaces import realtime_caption
from app.api.security import websocket_auth
from app.config import Settings
from app.services.core.observability import ApplicationError
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
)


class FakeCaptionModule:
    def __init__(self) -> None:
        self.user_ids: list[str] = []

    async def run(self, connection, *, user_id, authorize):
        self.user_ids.append(user_id)
        await connection.send_json({"type": "fake.ready"})


@pytest.fixture
def client(monkeypatch):
    app = FastAPI()
    app.include_router(realtime_caption.router)
    app.dependency_overrides[get_current_user_id] = lambda: "user-1"
    module = FakeCaptionModule()
    monkeypatch.setattr(realtime_caption, "realtime_caption_module", module)
    monkeypatch.setattr(
        realtime_caption,
        "realtime_caption_profile_resolver",
        ConfiguredRealtimeCaptionProfileResolver(
            Settings(
                _env_file=None,
                REALTIME_ASR={},
                REALTIME_CAPTION_PROVIDER="voxtral",
                REALTIME_CAPTION_ENABLED_PROVIDERS=["voxtral"],
                REALTIME_CAPTION_DEFAULT_WS_URL="ws://127.0.0.1:8001/v1/realtime",
                REALTIME_CAPTION_VOXTRAL_MODEL="fixture",
                REALTIME_CAPTION_USE_PROXY=False,
            )
        ),
    )
    monkeypatch.setattr(realtime_caption.settings, "REALTIME_CAPTION_MAX_SECONDS", 60)

    async def authenticate_token(*_args, **_kwargs):
        return SimpleNamespace(id="user-1")

    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate_token)
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "CORS_ALLOWED_ORIGINS", [])
    monkeypatch.setattr(websocket_auth.settings, "WS_ALLOW_MISSING_ORIGIN", True)
    with TestClient(app) as test_client:
        yield test_client, module


def test_capability_is_authenticated_and_provider_safe(client):
    test_client, _module = client
    response = test_client.get("/api/voice/captions/capability")
    assert response.status_code == 200
    assert response.json() == {
        "enabled": True,
        "mode": "streaming",
        "max_seconds": 60,
    }
    assert "provider" not in response.text
    assert "model" not in response.text


def test_shared_capability_offers_a_usable_mode_only_after_exact_hosted_match(
    client, monkeypatch
):
    test_client, _module = client
    endpoint = "wss://capability.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"
    monkeypatch.setenv("ASR_CAPABILITY_API_KEY", "fixture-only")
    config = Settings(
        _env_file=None,
        REALTIME_CAPTION_ENABLED_PROVIDERS=[],
        REALTIME_ASR={
            "default_profile": "caption",
            "profiles": {
                "caption": {
                    "provider": "fun_asr",
                    "model": "fun-asr-realtime",
                    "endpoint": endpoint,
                    "api_key_env": "ASR_CAPABILITY_API_KEY",
                },
            },
            "use_profiles_for": ["live_cc"],
        },
    )
    monkeypatch.setattr(
        realtime_caption,
        "realtime_caption_profile_resolver",
        ConfiguredRealtimeCaptionProfileResolver(config),
    )
    matches = []
    allowed = False

    def profile(feature, **binding):
        matches.append((feature, binding))
        if not allowed:
            raise ApplicationError(
                code="usage.temporarily_unavailable",
                status_code=503,
                safe_message="No matching route",
            )

    monkeypatch.setattr(
        realtime_caption,
        "get_usage_runtime",
        lambda: SimpleNamespace(hosted=True, profile=profile),
    )
    shared = "/api/voice/captions/capability"
    assert not test_client.get(shared).json()["enabled"]
    allowed = True
    assert test_client.get(shared).json() == {
        "enabled": True,
        "mode": "streaming",
        "max_seconds": 60,
    }
    assert not test_client.get("/api/voice/captions/dictation/capability").json()[
        "enabled"
    ]
    assert (
        matches
        == [
            (
                "realtime_captions",
                {
                    "provider": "fun_asr",
                    "endpoint": endpoint,
                    "model": "fun-asr-realtime",
                    "protocol": "live_session",
                },
            )
        ]
        * 2
    )


def test_caption_websocket_is_authenticated_and_delegated(client):
    test_client, module = client
    with test_client.websocket_connect(
        "/api/voice/captions/ws?token=valid"
    ) as websocket:
        assert websocket.receive_json() == {"type": "fake.ready"}
    assert module.user_ids == ["user-1"]


def test_caption_websocket_accepts_desktop_local_profile(client, monkeypatch):
    test_client, module = client
    monkeypatch.setattr(
        websocket_auth,
        "resolve_local_profile_user_id",
        lambda profile_id: "local:profile-1" if profile_id == "profile-1" else None,
    )

    with test_client.websocket_connect(
        "/api/voice/captions/ws?local_profile_id=profile-1"
    ) as websocket:
        assert websocket.receive_json() == {"type": "fake.ready"}

    assert module.user_ids == ["local:profile-1"]


def test_only_the_provider_neutral_product_route_is_exposed():
    paths = {route.path for route in realtime_caption.router.routes}
    assert "/api/voice/captions/ws" in paths
    assert "/api/realtime-captions/ws" not in paths
