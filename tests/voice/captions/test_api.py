from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers.core.client_capabilities import router as capabilities_router
from app.api.routers.voice_interfaces import realtime_caption
from app.api.security import websocket_auth
from app.api.security.auth_deps import AuthenticatedPrincipal, get_current_user
from app.asr_config import parse_asr_profiles
from app.config import Settings
from app.services.content.podcast.alignment_service import podcast_alignment_service
from app.services.core.observability import ApplicationError
from app.services.usage import live
from app.services.voice.realtime_caption import capabilities as caption_capabilities
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
    resolve_caption_profile,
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
    app.include_router(capabilities_router)
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedPrincipal(
        user_id=42, is_verified=True
    )
    module = FakeCaptionModule()
    monkeypatch.setattr(realtime_caption, "realtime_caption_module", module)
    monkeypatch.setattr(
        realtime_caption,
        "realtime_caption_profile_resolver",
        ConfiguredRealtimeCaptionProfileResolver(
            Settings(
                _env_file=None,
                ASR_PROFILES=parse_asr_profiles(
                    {
                        "ASR_LOCAL_PROVIDER": "voxtral",
                        "ASR_LOCAL_FEATURES": "live_cc,dictation",
                        "ASR_LOCAL_ENDPOINT": "ws://127.0.0.1:8001/v1/realtime",
                        "ASR_LOCAL_REALTIME_MODEL": "private-caption-model",
                        "ASR_LOCAL_API_KEY": "fixture-local-key",
                    }
                ),
                REALTIME_CAPTION_MAX_SECONDS=60,
                REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS=120,
                REALTIME_CAPTION_USE_PROXY=False,
            )
        ),
    )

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
    response = test_client.get("/api/client-capabilities")
    assert response.status_code == 200
    features = response.json()["features"]
    for feature, seconds in (("captions", 120), ("dictation", 60)):
        assert features[feature] == {
            "state": "available",
            "mode": "streaming",
            "max_seconds": seconds,
        }
    assert features.get("lookup_dictation") is None
    assert "voxtral" not in response.text
    assert "private-caption-model" not in response.text
    assert "ws://127.0.0.1:8001" not in response.text
    assert "fixture-local-key" not in response.text


def _pcm_tariff(endpoint, *, input_ms):
    return (
        SimpleNamespace(
            binding=SimpleNamespace(endpoint=endpoint),
            usage_contract="pcm16_duration_v1",
            meters=[SimpleNamespace(name="audio_seconds")],
        ),
        SimpleNamespace(
            unit="milliseconds",
            max_duration_seconds=90,
            max_input_units=input_ms,
            max_output_units=2000,
        ),
    )


@pytest.mark.parametrize(
    "profile_fields, provider_id, endpoint, model",
    [
        (
            {
                "PROVIDER": "aliyun",
                "WORKSPACE_HOST": "capability.cn-beijing.maas.aliyuncs.com",
                "API_KEY": "fixture-only",
            },
            "fun_asr",
            "wss://capability.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference",
            "fun-asr-realtime",
        ),
        (
            {
                "PROVIDER": "voxtral",
                "ENDPOINT": "ws://localhost:8001/v1/realtime",
                "REALTIME_MODEL": "fixture-model",
            },
            "voxtral",
            "ws://localhost:8001/v1/realtime",
            "fixture-model",
        ),
        (
            {
                "PROVIDER": "xfyun",
                "APP_ID": "app",
                "ACCESS_KEY_ID": "key",
                "ACCESS_KEY_SECRET": "secret",
            },
            "xfyun_rtasr",
            "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1",
            "rtasr",
        ),
    ],
)
def test_shared_capability_offers_a_usable_mode_only_after_exact_hosted_match(
    client, monkeypatch, profile_fields, provider_id, endpoint, model
):
    test_client, _module = client
    config = Settings(
        _env_file=None,
        REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS=60,
        ASR_PROFILES=parse_asr_profiles(
            {
                "ASR_CAPABILITY_FEATURES": "live_cc",
                **{
                    f"ASR_CAPABILITY_{key}": value
                    for key, value in profile_fields.items()
                },
            }
        ),
    )
    monkeypatch.setattr(
        realtime_caption,
        "realtime_caption_profile_resolver",
        ConfiguredRealtimeCaptionProfileResolver(config),
    )
    # The shared discovery route also checks alignment against the same usage runtime.
    monkeypatch.setattr(podcast_alignment_service, "config", config)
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
        return _pcm_tariff(endpoint, input_ms=45500)

    monkeypatch.setattr(
        caption_capabilities,
        "get_usage_runtime",
        lambda: SimpleNamespace(
            hosted=True, profile=profile, service=SimpleNamespace(paid_enabled=True)
        ),
    )
    denied = test_client.get("/api/client-capabilities")
    assert denied.status_code == 200
    assert denied.json()["features"].get("captions") is None
    allowed = True
    response = test_client.get("/api/client-capabilities")
    assert response.status_code == 200
    features = response.json()["features"]
    assert features["captions"] == {
        "state": "available",
        "mode": "streaming",
        "max_seconds": 45,
    }
    assert features.get("dictation") is None
    assert features.get("lookup_dictation") is None
    assert endpoint not in response.text
    assert (
        matches
        == [
            (
                "realtime_captions",
                {
                    "provider": provider_id,
                    "endpoint": endpoint,
                    "model": model,
                    "protocol": "live_session",
                },
            )
        ]
        * 2
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "suffix,input_ms,code",
    [
        ("/", 30_000, "usage.temporarily_unavailable"),
        ("", 14_999, "usage.quota_exhausted"),
    ],
)
async def test_hosted_alignment_never_opens_for_an_inexact_or_partial_window(
    monkeypatch, suffix, input_ms, code
):
    profile = resolve_caption_profile(
        Settings(
            _env_file=None,
            ASR_PROFILES=parse_asr_profiles(
                {
                    "ASR_TIMED_PROVIDER": "aliyun",
                    "ASR_TIMED_WORKSPACE_HOST": "timed.cn-beijing.maas.aliyuncs.com",
                    "ASR_TIMED_API_KEY": "synthetic",
                    "ASR_TIMED_FEATURES": "live_cc,podcast_alignment",
                }
            ),
        ),
        "podcast_alignment",
    )
    endpoint = "wss://timed.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"
    runtime = SimpleNamespace(
        hosted=True,
        service=SimpleNamespace(paid_enabled=True),
        profile=lambda *args, **kwargs: _pcm_tariff(
            endpoint + suffix, input_ms=input_ms
        ),
    )
    for module in (live, caption_capabilities):
        monkeypatch.setattr(module, "get_usage_runtime", lambda: runtime)
    assert not caption_capabilities.alignment_available(profile, window_seconds=15)
    adapter = SimpleNamespace(provider_id="fun_asr", open=AsyncMock())
    with pytest.raises(live.UsageVoiceError) as denied:
        await live.open_metered_session(
            "audio_transcription", adapter, profile.settings, None, max_seconds=15
        )
    assert denied.value.code == code
    adapter.open.assert_not_awaited()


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
